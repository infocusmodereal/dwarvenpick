package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.auth.AuthenticatedUserPrincipal
import com.dwarvenpick.app.datasource.CatalogDatasourceEntry
import com.dwarvenpick.app.datasource.DatasourceRegistryService
import com.dwarvenpick.app.query.QueryExecutionLimitPolicy
import com.dwarvenpick.app.query.QueryJustificationPolicy
import org.springframework.stereotype.Service

@Service
class EffectiveDatasourcePolicyService(
    private val datasourceRegistryService: DatasourceRegistryService,
    private val rbacService: RbacService,
    private val queryJustificationPolicy: QueryJustificationPolicy,
    private val queryExecutionLimitPolicy: QueryExecutionLimitPolicy,
) {
    fun listPermittedDatasources(principal: AuthenticatedUserPrincipal): List<DatasourceResponse> {
        val allAccessRules = rbacService.datasourceAccessSnapshot()
        return permittedCatalog(principal, allAccessRules)
            .map { datasource ->
                datasource.toResponse(
                    effectiveCredentialProfilePolicies(principal, datasource, allAccessRules),
                )
            }.toList()
    }

    fun listPermittedProfilePage(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String?,
        cursor: DatasourceProfileCursor?,
    ): DatasourceProfilePage {
        val allAccessRules = rbacService.datasourceAccessSnapshot()
        val page =
            permittedCatalog(principal, allAccessRules)
                .filter { datasource -> datasourceId == null || datasource.id == datasourceId }
                .filter { datasource -> cursor == null || datasource.id >= cursor.datasourceId }
                .sortedBy { it.id }
                .flatMap { datasource ->
                    candidateProfiles(principal, datasource, allAccessRules)
                        .asSequence()
                        .sorted()
                        .map { profile -> ProfilePosition(datasource, profile) }
                        .ifEmpty { sequenceOf(ProfilePosition(datasource, null)) }
                }.filter { position -> position.isAfter(cursor) }
                .take(PROFILE_PAGE_SIZE + 1)
                .toList()
        val entries = page.take(PROFILE_PAGE_SIZE)
        return DatasourceProfilePage(
            entries.map { (datasource, profile) ->
                DatasourceProfileEntry(
                    datasource.id,
                    datasource.name,
                    datasource.engine.name,
                    profile?.let { effectiveProfilePolicy(principal, datasource.id, it, allAccessRules) },
                )
            },
            entries.lastOrNull()?.takeIf { page.size > PROFILE_PAGE_SIZE }?.let {
                DatasourceProfileCursor(it.datasource.id, it.profile)
            },
        )
    }

    private data class ProfilePosition(
        val datasource: CatalogDatasourceEntry,
        val profile: String?,
    ) {
        fun isAfter(cursor: DatasourceProfileCursor?): Boolean =
            cursor == null ||
                datasource.id > cursor.datasourceId ||
                (datasource.id == cursor.datasourceId && profile.orEmpty() > cursor.credentialProfile.orEmpty())
    }

    private fun permittedCatalog(
        principal: AuthenticatedUserPrincipal,
        allAccessRules: List<DatasourceAccessRecord>,
    ): Sequence<CatalogDatasourceEntry> {
        val permittedDatasourceIds =
            if (principal.roles.contains(SYSTEM_ADMIN_ROLE)) {
                null
            } else {
                allAccessRules
                    .asSequence()
                    .filter { access -> access.groupId in principal.groups && access.canQuery }
                    .map { access -> access.datasourceId }
                    .toSet()
            }

        return datasourceRegistryService
            .listCatalogEntries()
            .asSequence()
            .filter { datasource -> permittedDatasourceIds == null || datasource.id in permittedDatasourceIds }
    }

    private fun candidateProfiles(
        principal: AuthenticatedUserPrincipal,
        datasource: CatalogDatasourceEntry,
        allAccessRules: List<DatasourceAccessRecord>,
    ): Set<String> {
        val configuredProfiles = datasource.credentialProfiles
        return if (principal.roles.contains(SYSTEM_ADMIN_ROLE)) {
            configuredProfiles
        } else {
            allAccessRules
                .asSequence()
                .filter { access ->
                    access.datasourceId == datasource.id &&
                        access.groupId in principal.groups &&
                        access.canQuery &&
                        access.credentialProfile in configuredProfiles
                }.map { access -> access.credentialProfile }
                .toSet()
        }
    }

    private fun effectiveCredentialProfilePolicies(
        principal: AuthenticatedUserPrincipal,
        datasource: CatalogDatasourceEntry,
        allAccessRules: List<DatasourceAccessRecord>,
    ): List<EffectiveCredentialProfilePolicyResponse> {
        val candidateProfiles = candidateProfiles(principal, datasource, allAccessRules)
        if (candidateProfiles.isEmpty()) {
            return emptyList()
        }

        val defaultProfile =
            runCatching {
                rbacService.resolveQueryAccessPolicy(principal, datasource.id, allAccessRules).credentialProfile
            }.getOrNull()
        val orderedProfiles =
            candidateProfiles.sortedWith(
                compareBy<String>({ profile -> if (profile == defaultProfile) 0 else 1 }, { profile -> profile }),
            )

        return orderedProfiles.map { credentialProfile ->
            effectiveProfilePolicy(principal, datasource.id, credentialProfile, allAccessRules)
        }
    }

    private fun effectiveProfilePolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
        allAccessRules: List<DatasourceAccessRecord>,
    ): EffectiveCredentialProfilePolicyResponse {
        val policy =
            rbacService.resolveQueryAccessPolicyForProfile(
                principal = principal,
                datasourceId = datasourceId,
                credentialProfile = credentialProfile,
                allAccessRules = allAccessRules,
            )
        val effectiveLimits = queryExecutionLimitPolicy.resolve(policy)
        return EffectiveCredentialProfilePolicyResponse(
            credentialProfile = credentialProfile,
            readOnly = policy.readOnly,
            canExport =
                rbacService.canUserExport(
                    principal = principal,
                    datasourceId = datasourceId,
                    credentialProfile = credentialProfile,
                    allAccessRules = allAccessRules,
                ),
            maxRowsPerQuery = effectiveLimits.maxRowsPerQuery,
            maxRuntimeSeconds = effectiveLimits.maxRuntimeSeconds,
            concurrencyLimit = effectiveLimits.concurrencyLimit,
            sysadmin = policy.sysadminProfile,
            justificationMode = queryJustificationPolicy.mode(policy.readOnly, policy.sysadminProfile),
        )
    }

    private fun CatalogDatasourceEntry.toResponse(
        credentialProfilePolicies: List<EffectiveCredentialProfilePolicyResponse>,
    ): DatasourceResponse =
        DatasourceResponse(
            id = id,
            name = name,
            engine = engine.name,
            credentialProfiles = credentialProfiles,
            sysadminCredentialProfiles = sysadminCredentialProfiles,
            credentialProfilePolicies = credentialProfilePolicies,
        )

    private companion object {
        private const val SYSTEM_ADMIN_ROLE = "SYSTEM_ADMIN"

        // Bound the JSON page even when IDs and names approach their database column size.
        private const val PROFILE_PAGE_SIZE = 12
    }
}
