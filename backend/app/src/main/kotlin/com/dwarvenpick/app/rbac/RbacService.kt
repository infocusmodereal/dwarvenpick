package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.auth.AuthenticatedUserPrincipal
import com.dwarvenpick.app.auth.DisabledUserException
import com.dwarvenpick.app.auth.UserAccountService
import com.dwarvenpick.app.auth.UserNotFoundException
import com.dwarvenpick.app.datasource.CatalogDatasourceEntry
import com.dwarvenpick.app.datasource.DatasourceEngine
import com.dwarvenpick.app.datasource.DatasourceRegistryService
import jakarta.annotation.PostConstruct
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.util.Locale

class GroupNotFoundException(
    override val message: String,
) : RuntimeException(message)

class DatasourceNotFoundException(
    override val message: String,
) : RuntimeException(message)

class QueryAccessDeniedException(
    override val message: String,
) : RuntimeException(message)

data class QueryAccessPolicy(
    val credentialProfile: String,
    val engine: DatasourceEngine,
    val readOnly: Boolean,
    val maxRowsPerQuery: Int,
    val maxRuntimeSeconds: Int,
    val concurrencyLimit: Int,
    val authorization: Map<String, Any?> = emptyMap(),
    val sysadminProfile: Boolean = false,
)

data class GroupRecord(
    val id: String,
    val name: String,
    var description: String?,
    val members: MutableSet<String>,
)

data class DatasourceAccessRecord(
    val groupId: String,
    val datasourceId: String,
    var canQuery: Boolean,
    var canExport: Boolean,
    var readOnly: Boolean,
    var maxRowsPerQuery: Int?,
    var maxRuntimeSeconds: Int?,
    var concurrencyLimit: Int?,
    var credentialProfile: String,
)

@Service
class RbacService(
    private val userAccountService: UserAccountService,
    private val datasourceRegistryService: DatasourceRegistryService,
    private val rbacRepository: RbacRepository,
) {
    private val protectedGroupIds = setOf("platform-admins", "analytics-users")

    @PostConstruct
    fun initialize() {
        seedGroups()
        seedAccessMappings()
    }

    @Synchronized
    fun resetState() {
        rbacRepository.clear()
        datasourceRegistryService.resetState()
        seedGroups()
        seedAccessMappings()
    }

    fun listGroups(): List<GroupResponse> =
        rbacRepository
            .listGroups()
            .sortedBy { it.name.lowercase(Locale.getDefault()) }
            .map { group -> group.toResponse() }

    fun createGroup(request: CreateGroupRequest): GroupResponse {
        val groupId = request.name.trim()
        if (rbacRepository.findGroup(groupId) != null) {
            throw IllegalArgumentException("Group '$groupId' already exists.")
        }

        val group =
            GroupRecord(
                id = groupId,
                name = groupId,
                description = request.description?.trim()?.ifBlank { null },
                members = linkedSetOf(),
            )
        rbacRepository.saveGroup(group)

        return group.toResponse()
    }

    fun updateGroup(
        groupId: String,
        request: UpdateGroupRequest,
    ): GroupResponse {
        val group = rbacRepository.findGroup(groupId) ?: throw GroupNotFoundException("Group '$groupId' was not found.")

        group.description = request.description?.trim()?.ifBlank { null }
        rbacRepository.saveGroup(group)
        return group.toResponse()
    }

    @Transactional
    fun addMember(
        groupId: String,
        username: String,
    ): GroupResponse {
        val group = rbacRepository.findGroup(groupId, forUpdate = true) ?: throw GroupNotFoundException("Group '$groupId' was not found.")

        val normalizedUsername = username.trim()
        if (normalizedUsername.isBlank()) {
            throw IllegalArgumentException("Username is required.")
        }

        try {
            userAccountService.addGroupMembership(normalizedUsername, groupId)
        } catch (ex: UserNotFoundException) {
            throw ex
        } catch (ex: DisabledUserException) {
            throw ex
        }

        group.members.add(normalizedUsername)
        return group.toResponse()
    }

    @Transactional
    fun removeMember(
        groupId: String,
        username: String,
    ): GroupResponse {
        val group = rbacRepository.findGroup(groupId) ?: throw GroupNotFoundException("Group '$groupId' was not found.")

        val normalizedUsername = username.trim()
        if (normalizedUsername.isBlank()) {
            throw IllegalArgumentException("Username is required.")
        }

        try {
            userAccountService.removeGroupMembership(normalizedUsername, groupId)
        } catch (ex: UserNotFoundException) {
            throw ex
        } catch (ex: DisabledUserException) {
            throw ex
        }

        group.members.remove(normalizedUsername)
        return group.toResponse()
    }

    @Transactional
    fun deleteGroup(groupId: String): Boolean {
        val normalizedGroupId = groupId.trim()
        if (normalizedGroupId.isBlank()) {
            throw IllegalArgumentException("groupId is required.")
        }

        if (normalizedGroupId in protectedGroupIds) {
            throw IllegalArgumentException("Group '$normalizedGroupId' is a system group and cannot be deleted.")
        }

        rbacRepository.deleteGroup(normalizedGroupId)
            ?: throw GroupNotFoundException("Group '$normalizedGroupId' was not found.")

        return true
    }

    fun listDatasourceCatalog(): List<DatasourceResponse> =
        datasourceRegistryService.listCatalogEntries().map { catalog -> catalog.toResponse() }

    fun listDatasourceAccess(groupId: String?): List<DatasourceAccessResponse> =
        rbacRepository
            .listDatasourceAccess(groupId)
            .asSequence()
            .sortedWith(compareBy({ access -> access.groupId }, { access -> access.datasourceId }))
            .map { access -> access.toResponse() }
            .toList()

    fun upsertDatasourceAccess(
        groupId: String,
        datasourceId: String,
        request: UpsertDatasourceAccessRequest,
    ): DatasourceAccessResponse {
        if (rbacRepository.findGroup(groupId) == null) {
            throw GroupNotFoundException("Group '$groupId' was not found.")
        }

        if (!datasourceRegistryService.hasDatasource(datasourceId)) {
            throw DatasourceNotFoundException("Datasource '$datasourceId' was not found.")
        }

        val credentialProfile = request.credentialProfile.trim()
        if (credentialProfile.isBlank()) {
            throw IllegalArgumentException("credentialProfile is required.")
        }

        if (!datasourceRegistryService.credentialProfilesForDatasource(datasourceId).contains(credentialProfile)) {
            throw IllegalArgumentException(
                "credentialProfile '$credentialProfile' is not available for datasource '$datasourceId'.",
            )
        }

        val key = accessKey(groupId, datasourceId)
        val existing = rbacRepository.listDatasourceAccess().firstOrNull { accessKey(it.groupId, it.datasourceId) == key }
        val record =
            existing
                ?: DatasourceAccessRecord(
                    groupId = groupId,
                    datasourceId = datasourceId,
                    canQuery = request.canQuery,
                    canExport = request.canExport,
                    readOnly = request.readOnly,
                    maxRowsPerQuery = request.maxRowsPerQuery,
                    maxRuntimeSeconds = request.maxRuntimeSeconds,
                    concurrencyLimit = request.concurrencyLimit,
                    credentialProfile = credentialProfile,
                )

        record.canQuery = request.canQuery
        record.canExport = request.canExport
        record.readOnly = request.readOnly
        record.maxRowsPerQuery = request.maxRowsPerQuery
        record.maxRuntimeSeconds = request.maxRuntimeSeconds
        record.concurrencyLimit = request.concurrencyLimit
        record.credentialProfile = credentialProfile

        rbacRepository.saveDatasourceAccess(record)
        return record.toResponse()
    }

    fun deleteDatasourceAccess(
        groupId: String,
        datasourceId: String,
    ): Boolean = rbacRepository.deleteDatasourceAccess(groupId, datasourceId)

    internal fun datasourceAccessSnapshot(): List<DatasourceAccessRecord> = rbacRepository.listDatasourceAccess()

    fun canUserQuery(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
    ): Boolean {
        if (!datasourceRegistryService.hasDatasource(datasourceId)) {
            throw DatasourceNotFoundException("Datasource '$datasourceId' was not found.")
        }

        if (principal.roles.contains("SYSTEM_ADMIN")) {
            return true
        }

        return rbacRepository.listDatasourceAccess().any { access ->
            access.datasourceId == datasourceId &&
                access.groupId in principal.groups &&
                access.canQuery
        }
    }

    fun canReadQueryResults(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
    ): Boolean =
        try {
            // Use the profile that produced the results, including for automatic RBAC selection.
            resolveQueryAccessPolicy(principal, datasourceId, credentialProfile)
            true
        } catch (_: QueryAccessDeniedException) {
            false
        } catch (_: DatasourceNotFoundException) {
            false
        } catch (_: IllegalArgumentException) {
            false
        }

    fun canUserExport(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
    ): Boolean =
        canUserExport(
            principal = principal,
            datasourceId = datasourceId,
            credentialProfile = credentialProfile,
            allAccessRules = rbacRepository.listDatasourceAccess(),
        )

    internal fun canUserExport(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
        allAccessRules: List<DatasourceAccessRecord>,
    ): Boolean {
        if (!datasourceRegistryService.hasDatasource(datasourceId)) {
            throw DatasourceNotFoundException("Datasource '$datasourceId' was not found.")
        }

        return canExportForProfile(principal, datasourceId, credentialProfile, allAccessRules)
    }

    internal fun canExportForProfile(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
        allAccessRules: List<DatasourceAccessRecord>,
    ): Boolean {
        val normalizedCredentialProfile = credentialProfile.trim()
        if (normalizedCredentialProfile.isBlank()) {
            return false
        }

        if (principal.roles.contains("SYSTEM_ADMIN")) {
            return true
        }

        return allAccessRules.any { access ->
            access.datasourceId == datasourceId &&
                access.groupId in principal.groups &&
                access.credentialProfile == normalizedCredentialProfile &&
                access.canExport
        }
    }

    fun resolveQueryAccessPolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        requestedCredentialProfile: String?,
    ): QueryAccessPolicy =
        resolveQueryAccessPolicy(
            principal = principal,
            datasourceId = datasourceId,
            requestedCredentialProfile = requestedCredentialProfile,
            allAccessRules = rbacRepository.listDatasourceAccess(),
        )

    internal fun resolveQueryAccessPolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        requestedCredentialProfile: String?,
        allAccessRules: List<DatasourceAccessRecord>,
    ): QueryAccessPolicy {
        val requested = requestedCredentialProfile?.trim()?.ifBlank { null }
        if (requested == null) {
            return resolveQueryAccessPolicy(principal, datasourceId, allAccessRules)
        }

        return resolveQueryAccessPolicyForProfile(
            principal = principal,
            datasourceId = datasourceId,
            credentialProfile = requested,
            allAccessRules = allAccessRules,
        )
    }

    fun resolveQueryAccessPolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
    ): QueryAccessPolicy =
        resolveQueryAccessPolicy(
            principal = principal,
            datasourceId = datasourceId,
            allAccessRules = rbacRepository.listDatasourceAccess(),
        )

    internal fun resolveQueryAccessPolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        allAccessRules: List<DatasourceAccessRecord>,
    ): QueryAccessPolicy {
        if (!datasourceRegistryService.hasDatasource(datasourceId)) {
            throw DatasourceNotFoundException("Datasource '$datasourceId' was not found.")
        }

        val matchingAccessRules =
            allAccessRules
                .asSequence()
                .filter { access ->
                    access.datasourceId == datasourceId &&
                        access.canQuery &&
                        (principal.roles.contains("SYSTEM_ADMIN") || access.groupId in principal.groups)
                }.sortedWith(compareBy({ access -> access.groupId }, { access -> access.credentialProfile }))
                .toList()

        if (matchingAccessRules.isEmpty()) {
            if (principal.roles.contains("SYSTEM_ADMIN")) {
                val availableProfiles = datasourceRegistryService.listCredentialProfiles(datasourceId).associateBy { it.profileId }
                val selectedProfile =
                    listOf(
                        "admin",
                        "admin-ro",
                        "read-write",
                        "readwrite",
                        "rw",
                        "writer",
                        "default",
                        "read-only",
                        "readonly",
                        "ro",
                    ).firstOrNull { candidate -> candidate in availableProfiles }
                        ?: availableProfiles.keys.sorted().firstOrNull()
                        ?: throw QueryAccessDeniedException(
                            "No credential profile is available for datasource '$datasourceId'.",
                        )

                return QueryAccessPolicy(
                    credentialProfile = selectedProfile,
                    sysadminProfile = availableProfiles.getValue(selectedProfile).sysadmin,
                    engine = datasourceRegistryService.engineForDatasource(datasourceId),
                    readOnly = false,
                    maxRowsPerQuery = 5000,
                    maxRuntimeSeconds = 300,
                    concurrencyLimit = 5,
                    authorization = authorizationEvidence(principal, emptyList()),
                )
            }

            throw QueryAccessDeniedException("Datasource access denied for query execution.")
        }

        val availableProfiles = datasourceRegistryService.listCredentialProfiles(datasourceId).associateBy { it.profileId }
        val selectedCredentialProfile =
            matchingAccessRules
                .map { access -> access.credentialProfile }
                .firstOrNull { credentialProfile -> credentialProfile in availableProfiles }
                ?: throw QueryAccessDeniedException(
                    "No valid credential profile is configured for datasource '$datasourceId'.",
                )
        val selectedAccessRules =
            matchingAccessRules.filter { access -> access.credentialProfile == selectedCredentialProfile }

        return QueryAccessPolicy(
            credentialProfile = selectedCredentialProfile,
            sysadminProfile = availableProfiles.getValue(selectedCredentialProfile).sysadmin,
            engine = datasourceRegistryService.engineForDatasource(datasourceId),
            readOnly = selectedAccessRules.all { access -> access.readOnly },
            maxRowsPerQuery = resolveLimit(selectedAccessRules.map { access -> access.maxRowsPerQuery }, 5000),
            maxRuntimeSeconds = resolveLimit(selectedAccessRules.map { access -> access.maxRuntimeSeconds }, 300),
            concurrencyLimit = resolveLimit(selectedAccessRules.map { access -> access.concurrencyLimit }, 5),
            authorization = authorizationEvidence(principal, selectedAccessRules),
        )
    }

    internal fun resolveQueryAccessPolicyForProfile(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
        allAccessRules: List<DatasourceAccessRecord>,
    ): QueryAccessPolicy {
        if (!datasourceRegistryService.hasDatasource(datasourceId)) {
            throw DatasourceNotFoundException("Datasource '$datasourceId' was not found.")
        }

        val profile =
            datasourceRegistryService.listCredentialProfiles(datasourceId).firstOrNull { it.profileId == credentialProfile }
                ?: throw IllegalArgumentException(
                    "credentialProfile '$credentialProfile' is not available for datasource '$datasourceId'.",
                )
        return resolveConfiguredProfilePolicy(
            principal,
            datasourceId,
            credentialProfile,
            datasourceRegistryService.engineForDatasource(datasourceId),
            profile.sysadmin,
            allAccessRules,
        )
    }

    internal fun resolveConfiguredProfilePolicy(
        principal: AuthenticatedUserPrincipal,
        datasourceId: String,
        credentialProfile: String,
        engine: DatasourceEngine,
        sysadmin: Boolean,
        allAccessRules: List<DatasourceAccessRecord>,
    ): QueryAccessPolicy {
        val isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN")
        val matchingAccessRules =
            allAccessRules
                .asSequence()
                .filter { access ->
                    access.datasourceId == datasourceId &&
                        access.canQuery &&
                        access.credentialProfile == credentialProfile &&
                        (isSystemAdmin || access.groupId in principal.groups)
                }.sortedWith(compareBy({ access -> access.groupId }, { access -> access.credentialProfile }))
                .toList()

        if (matchingAccessRules.isEmpty() && !isSystemAdmin) {
            throw QueryAccessDeniedException("Datasource access denied for query execution.")
        }

        val resolvedReadOnly =
            if (matchingAccessRules.isEmpty()) {
                false
            } else {
                matchingAccessRules.all { access -> access.readOnly }
            }

        return QueryAccessPolicy(
            credentialProfile = credentialProfile,
            sysadminProfile = sysadmin,
            engine = engine,
            readOnly = resolvedReadOnly,
            maxRowsPerQuery = resolveLimit(matchingAccessRules.map { access -> access.maxRowsPerQuery }, 5000),
            maxRuntimeSeconds = resolveLimit(matchingAccessRules.map { access -> access.maxRuntimeSeconds }, 300),
            concurrencyLimit = resolveLimit(matchingAccessRules.map { access -> access.concurrencyLimit }, 5),
            authorization = authorizationEvidence(principal, matchingAccessRules),
        )
    }

    private fun authorizationEvidence(
        principal: AuthenticatedUserPrincipal,
        rules: List<DatasourceAccessRecord>,
    ): Map<String, Any?> =
        mapOf(
            "schemaVersion" to 1,
            "userId" to principal.userId,
            "roles" to principal.roles.sorted(),
            "groups" to principal.groups.sorted(),
            "systemAdmin" to principal.roles.contains("SYSTEM_ADMIN"),
            "resolution" to if (rules.isEmpty()) "SYSTEM_ADMIN_DEFAULT" else "GROUP_RULES",
            "rules" to
                rules.map { rule ->
                    mapOf(
                        "groupId" to rule.groupId,
                        "datasourceId" to rule.datasourceId,
                        "credentialProfile" to rule.credentialProfile,
                        "canQuery" to rule.canQuery,
                        "canExport" to rule.canExport,
                        "readOnly" to rule.readOnly,
                        "maxRowsPerQuery" to rule.maxRowsPerQuery,
                        "maxRuntimeSeconds" to rule.maxRuntimeSeconds,
                        "concurrencyLimit" to rule.concurrencyLimit,
                    )
                },
        )

    private fun resolveLimit(
        values: List<Int?>,
        defaultValue: Int,
    ): Int {
        val configured = values.filterNotNull()
        val positive = configured.filter { it > 0 }
        if (positive.isNotEmpty()) {
            return positive.min()
        }
        if (configured.any { it == 0 }) {
            return Int.MAX_VALUE
        }

        return defaultValue
    }

    private fun seedGroups() {
        val adminGroupId = "platform-admins"
        val adminSeedUser = userAccountService.currentUserPrincipal("admin")
        val adminGroup =
            rbacRepository.findGroup(adminGroupId)
                ?: GroupRecord(
                    id = adminGroupId,
                    name = adminGroupId,
                    description = "System administrators with governance permissions.",
                    members = linkedSetOf(),
                ).also { group -> rbacRepository.saveGroup(group) }
        if (adminSeedUser != null) {
            userAccountService.addGroupMembership("admin", adminGroupId)
            if ("admin" !in adminGroup.members) {
                rbacRepository.addMember(adminGroupId, "admin")
            }
        }

        val analystsGroupId = "analytics-users"
        val analystSeedUser = userAccountService.currentUserPrincipal("analyst")
        val analystGroup =
            rbacRepository.findGroup(analystsGroupId)
                ?: GroupRecord(
                    id = analystsGroupId,
                    name = analystsGroupId,
                    description = "Analysts with warehouse query access.",
                    members = linkedSetOf(),
                ).also { group -> rbacRepository.saveGroup(group) }
        if (analystSeedUser != null) {
            userAccountService.addGroupMembership("analyst", analystsGroupId)
            if ("analyst" !in analystGroup.members) {
                rbacRepository.addMember(analystsGroupId, "analyst")
            }
        }
    }

    private fun seedAccessMappings() {
        val allDatasourceIds = datasourceRegistryService.listCatalogEntries().map { datasource -> datasource.id }
        val existingAccessKeys =
            rbacRepository
                .listDatasourceAccess()
                .map { access -> accessKey(access.groupId, access.datasourceId) }
                .toSet()
        allDatasourceIds.forEach { datasourceId ->
            val key = accessKey("platform-admins", datasourceId)
            val hasAdminReadonlyProfile =
                datasourceRegistryService
                    .credentialProfilesForDatasource(datasourceId)
                    .contains("admin-ro")
            if (key !in existingAccessKeys && hasAdminReadonlyProfile) {
                rbacRepository.saveDatasourceAccess(
                    DatasourceAccessRecord(
                        groupId = "platform-admins",
                        datasourceId = datasourceId,
                        canQuery = true,
                        canExport = true,
                        readOnly = false,
                        maxRowsPerQuery = 5000,
                        maxRuntimeSeconds = 300,
                        concurrencyLimit = 5,
                        credentialProfile = "admin-ro",
                    ),
                )
            }
        }

        val analyticsTrinoKey = accessKey("analytics-users", "trino-warehouse")
        if (
            analyticsTrinoKey !in existingAccessKeys &&
            datasourceRegistryService.hasDatasource("trino-warehouse") &&
            datasourceRegistryService.credentialProfilesForDatasource("trino-warehouse").contains("analyst-ro")
        ) {
            rbacRepository.saveDatasourceAccess(
                DatasourceAccessRecord(
                    groupId = "analytics-users",
                    datasourceId = "trino-warehouse",
                    canQuery = true,
                    canExport = false,
                    readOnly = true,
                    maxRowsPerQuery = 2000,
                    maxRuntimeSeconds = 180,
                    concurrencyLimit = 2,
                    credentialProfile = "analyst-ro",
                ),
            )
        }
    }

    private fun accessKey(
        groupId: String,
        datasourceId: String,
    ): String = "$groupId::$datasourceId"

    private fun GroupRecord.toResponse(): GroupResponse =
        GroupResponse(
            id = id,
            name = name,
            description = description,
            members = members.toSet(),
        )

    private fun DatasourceAccessRecord.toResponse(): DatasourceAccessResponse =
        DatasourceAccessResponse(
            groupId = groupId,
            datasourceId = datasourceId,
            canQuery = canQuery,
            canExport = canExport,
            readOnly = readOnly,
            maxRowsPerQuery = maxRowsPerQuery,
            maxRuntimeSeconds = maxRuntimeSeconds,
            concurrencyLimit = concurrencyLimit,
            credentialProfile = credentialProfile,
        )

    private fun CatalogDatasourceEntry.toResponse(): DatasourceResponse =
        DatasourceResponse(
            id = id,
            name = name,
            engine = engine.name,
            credentialProfiles = credentialProfiles,
            sysadminCredentialProfiles = sysadminCredentialProfiles,
        )
}
