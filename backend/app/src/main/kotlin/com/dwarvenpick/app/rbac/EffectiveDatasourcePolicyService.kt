package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.auth.AuthenticatedUserPrincipal
import com.dwarvenpick.app.datasource.CatalogDatasourceEntry
import com.dwarvenpick.app.datasource.DatasourceRegistryService
import com.dwarvenpick.app.query.QueryExecutionLimitPolicy
import com.dwarvenpick.app.query.QueryJustificationPolicy
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional

@Service
class EffectiveDatasourcePolicyService(
    private val datasourceRegistryService: DatasourceRegistryService,
    private val rbacService: RbacService,
    private val rbacRepository: RbacRepository,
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

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun listPermittedProfilePage(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String?,
        cursor: DatasourceProfileCursor?,
    ): DatasourceProfilePage {
        val groups = principal.groups.takeUnless { principal.roles.contains(SYSTEM_ADMIN_ROLE) }
        val page = rbacRepository.listPermittedProfilePage(datasourceId, cursor, groups, PROFILE_PAGE_SIZE + 1)
        val entries = page.take(PROFILE_PAGE_SIZE)
        val accessRules = rbacRepository.listDatasourceAccessForProfiles(entries)
        return DatasourceProfilePage(
            entries.map { entry ->
                val policy =
                    rbacService.resolveConfiguredProfilePolicy(
                        principal,
                        entry.id,
                        entry.credentialProfile,
                        entry.engine,
                        entry.sysadmin,
                        accessRules,
                    )
                val canExport = rbacService.canExportForProfile(principal, entry.id, entry.credentialProfile, accessRules)
                DatasourceProfileEntry(entry.id, entry.name, entry.engine.name, effectiveProfilePolicy(policy, canExport))
            },
            entries.lastOrNull()?.takeIf { page.size > PROFILE_PAGE_SIZE }?.let {
                DatasourceProfileCursor(it.id, it.credentialProfile)
            },
        )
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
            val policy = rbacService.resolveQueryAccessPolicyForProfile(principal, datasource.id, credentialProfile, allAccessRules)
            val canExport = rbacService.canUserExport(principal, datasource.id, credentialProfile, allAccessRules)
            effectiveProfilePolicy(policy, canExport)
        }
    }

    private fun effectiveProfilePolicy(
        policy: QueryAccessPolicy,
        canExport: Boolean,
    ): EffectiveCredentialProfilePolicyResponse {
        val effectiveLimits = queryExecutionLimitPolicy.resolve(policy)
        return EffectiveCredentialProfilePolicyResponse(
            credentialProfile = policy.credentialProfile,
            readOnly = policy.readOnly,
            canExport = canExport,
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
