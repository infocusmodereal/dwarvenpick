package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.datasource.DatasourceEngine
import com.dwarvenpick.app.persistence.PersistenceSchemaInitializer
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.RowMapper
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional
import java.sql.ResultSet

@Repository
class RbacRepository(
    jdbcTemplate: JdbcTemplate,
    @Suppress("unused") private val persistenceSchemaInitializer: PersistenceSchemaInitializer,
) {
    private val namedParameterJdbcTemplate = NamedParameterJdbcTemplate(jdbcTemplate)
    private val groupRowMapper = RowMapper { resultSet, _ -> resultSet.toGroupRecord() }
    private val accessRowMapper = RowMapper { resultSet, _ -> resultSet.toDatasourceAccessRecord() }

    fun listGroups(): List<GroupRecord> =
        namedParameterJdbcTemplate.query(
            """
            SELECT group_id, group_name, description
            FROM rbac_groups
            ORDER BY group_name
            """.trimIndent(),
            emptyMap<String, Any>(),
            groupRowMapper,
        )

    fun findGroup(
        groupId: String,
        forUpdate: Boolean = false,
    ): GroupRecord? =
        namedParameterJdbcTemplate
            .query(
                """
                SELECT group_id, group_name, description
                FROM rbac_groups
                WHERE group_id = :groupId
                ${if (forUpdate) "FOR UPDATE" else ""}
                """.trimIndent(),
                mapOf("groupId" to groupId),
                groupRowMapper,
            ).firstOrNull()

    @Transactional
    fun saveGroup(group: GroupRecord) {
        val parameters = mapOf("groupId" to group.id, "groupName" to group.name, "description" to group.description)
        val updated =
            namedParameterJdbcTemplate.update(
                "UPDATE rbac_groups SET group_name = :groupName, description = :description WHERE group_id = :groupId",
                parameters,
            )
        if (updated == 0) {
            namedParameterJdbcTemplate.update(
                "INSERT INTO rbac_groups (group_id, group_name, description) VALUES (:groupId, :groupName, :description)",
                parameters,
            )
        }
    }

    @Transactional
    fun addMember(
        groupId: String,
        username: String,
    ) {
        namedParameterJdbcTemplate.update(
            """
            DELETE FROM app_user_groups
            WHERE group_id = :groupId
              AND username = :username
            """.trimIndent(),
            mapOf("groupId" to groupId, "username" to username),
        )
        namedParameterJdbcTemplate.update(
            """
            INSERT INTO app_user_groups (group_id, username)
            VALUES (:groupId, :username)
            """.trimIndent(),
            mapOf("groupId" to groupId, "username" to username),
        )
    }

    fun removeMember(
        groupId: String,
        username: String,
    ) {
        namedParameterJdbcTemplate.update(
            """
            DELETE FROM app_user_groups
            WHERE group_id = :groupId
              AND username = :username
            """.trimIndent(),
            mapOf("groupId" to groupId, "username" to username),
        )
    }

    @Transactional
    fun deleteGroup(groupId: String): GroupRecord? {
        val group = findGroup(groupId, forUpdate = true) ?: return null
        namedParameterJdbcTemplate.queryForList(
            """
            SELECT username FROM app_users
            WHERE username IN (SELECT username FROM app_user_groups WHERE group_id = :groupId)
            ORDER BY username FOR UPDATE
            """.trimIndent(),
            mapOf("groupId" to groupId),
            String::class.java,
        )
        namedParameterJdbcTemplate.update(
            "DELETE FROM rbac_datasource_access WHERE group_id = :groupId",
            mapOf("groupId" to groupId),
        )
        namedParameterJdbcTemplate.update(
            "DELETE FROM app_user_groups WHERE group_id = :groupId",
            mapOf("groupId" to groupId),
        )
        namedParameterJdbcTemplate.update(
            "DELETE FROM rbac_groups WHERE group_id = :groupId",
            mapOf("groupId" to groupId),
        )
        return group
    }

    fun listDatasourceAccess(groupId: String? = null): List<DatasourceAccessRecord> =
        if (groupId == null) {
            queryDatasourceAccess("", MapSqlParameterSource())
        } else {
            queryDatasourceAccess("WHERE group_id = :groupId", MapSqlParameterSource("groupId", groupId))
        }

    internal fun listDatasourceAccessForProfiles(profiles: List<CatalogProfileEntry>): List<DatasourceAccessRecord> =
        if (profiles.isEmpty()) {
            emptyList()
        } else {
            queryDatasourceAccess(
                "WHERE (datasource_id, credential_profile) IN (:profiles)",
                MapSqlParameterSource("profiles", profiles.map { arrayOf(it.id, it.credentialProfile) }),
            )
        }

    private fun queryDatasourceAccess(
        whereClause: String,
        parameters: MapSqlParameterSource,
    ): List<DatasourceAccessRecord> =
        namedParameterJdbcTemplate.query(
            """
            SELECT group_id, datasource_id, can_query, can_export, read_only, max_rows_per_query,
                   max_runtime_seconds, concurrency_limit, credential_profile
            FROM rbac_datasource_access
            $whereClause
            ORDER BY group_id, datasource_id
            """.trimIndent(),
            parameters,
            accessRowMapper,
        )

    internal fun listPermittedProfilePage(
        datasourceId: String?,
        cursor: DatasourceProfileCursor?,
        groups: Set<String>?,
        limit: Int,
    ): List<CatalogProfileEntry> {
        if (groups?.isEmpty() == true) return emptyList()

        val conditions = mutableListOf<String>()
        val parameters = MapSqlParameterSource("limit", limit)
        if (datasourceId != null) {
            conditions += "d.datasource_id = :datasourceId"
            parameters.addValue("datasourceId", datasourceId)
        }
        if (cursor != null) {
            conditions +=
                "(d.datasource_id > :afterDatasourceId OR " +
                "(d.datasource_id = :afterDatasourceId AND p.profile_id > :afterProfile))"
            parameters.addValue("afterDatasourceId", cursor.datasourceId)
            parameters.addValue("afterProfile", cursor.credentialProfile)
        }
        if (groups != null) {
            conditions +=
                """
                EXISTS (
                    SELECT 1 FROM rbac_datasource_access a
                    WHERE a.datasource_id = d.datasource_id AND a.credential_profile = p.profile_id
                      AND a.can_query = TRUE AND a.group_id IN (:groups)
                )
                """.trimIndent()
            parameters.addValue("groups", groups)
        }
        val whereClause = if (conditions.isEmpty()) "" else conditions.joinToString(" AND ", prefix = "WHERE ")
        return namedParameterJdbcTemplate.query(
            """
            SELECT d.datasource_id, d.datasource_name, d.engine, p.profile_id, p.sysadmin
            FROM managed_datasources d
            JOIN managed_credential_profiles p ON p.datasource_id = d.datasource_id
            $whereClause
            ORDER BY d.datasource_id, p.profile_id
            LIMIT :limit
            """.trimIndent(),
            parameters,
        ) { row, _ ->
            CatalogProfileEntry(
                id = row.getString("datasource_id"),
                name = row.getString("datasource_name"),
                engine = DatasourceEngine.valueOf(row.getString("engine")),
                credentialProfile = row.getString("profile_id"),
                sysadmin = row.getBoolean("sysadmin"),
            )
        }
    }

    @Transactional
    fun saveDatasourceAccess(record: DatasourceAccessRecord) {
        namedParameterJdbcTemplate.update(
            """
            DELETE FROM rbac_datasource_access
            WHERE group_id = :groupId
              AND datasource_id = :datasourceId
            """.trimIndent(),
            mapOf("groupId" to record.groupId, "datasourceId" to record.datasourceId),
        )
        namedParameterJdbcTemplate.update(
            """
            INSERT INTO rbac_datasource_access (
              group_id,
              datasource_id,
              can_query,
              can_export,
              read_only,
              max_rows_per_query,
              max_runtime_seconds,
              concurrency_limit,
              credential_profile
            ) VALUES (
              :groupId,
              :datasourceId,
              :canQuery,
              :canExport,
              :readOnly,
              :maxRowsPerQuery,
              :maxRuntimeSeconds,
              :concurrencyLimit,
              :credentialProfile
            )
            """.trimIndent(),
            record.toParameters(),
        )
    }

    fun deleteDatasourceAccess(
        groupId: String,
        datasourceId: String,
    ): Boolean =
        namedParameterJdbcTemplate.update(
            """
            DELETE FROM rbac_datasource_access
            WHERE group_id = :groupId
              AND datasource_id = :datasourceId
            """.trimIndent(),
            mapOf("groupId" to groupId, "datasourceId" to datasourceId),
        ) > 0

    @Transactional
    fun clear() {
        namedParameterJdbcTemplate.update("DELETE FROM rbac_datasource_access", emptyMap<String, Any>())
        namedParameterJdbcTemplate.update("DELETE FROM app_user_groups", emptyMap<String, Any>())
        namedParameterJdbcTemplate.update("DELETE FROM rbac_groups", emptyMap<String, Any>())
    }

    private fun DatasourceAccessRecord.toParameters(): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("groupId", groupId)
            .addValue("datasourceId", datasourceId)
            .addValue("canQuery", canQuery)
            .addValue("canExport", canExport)
            .addValue("readOnly", readOnly)
            .addValue("maxRowsPerQuery", maxRowsPerQuery)
            .addValue("maxRuntimeSeconds", maxRuntimeSeconds)
            .addValue("concurrencyLimit", concurrencyLimit)
            .addValue("credentialProfile", credentialProfile)

    private fun ResultSet.toGroupRecord(): GroupRecord {
        val groupId = getString("group_id")
        return GroupRecord(
            id = groupId,
            name = getString("group_name"),
            description = getString("description"),
            members =
                namedParameterJdbcTemplate
                    .queryForList(
                        "SELECT username FROM app_user_groups WHERE group_id = :groupId ORDER BY username",
                        mapOf("groupId" to groupId),
                        String::class.java,
                    ).toMutableSet(),
        )
    }

    private fun ResultSet.toDatasourceAccessRecord(): DatasourceAccessRecord =
        DatasourceAccessRecord(
            groupId = getString("group_id"),
            datasourceId = getString("datasource_id"),
            canQuery = getBoolean("can_query"),
            canExport = getBoolean("can_export"),
            readOnly = getBoolean("read_only"),
            maxRowsPerQuery = nullableInt("max_rows_per_query"),
            maxRuntimeSeconds = nullableInt("max_runtime_seconds"),
            concurrencyLimit = nullableInt("concurrency_limit"),
            credentialProfile = getString("credential_profile"),
        )

    private fun ResultSet.nullableInt(columnName: String): Int? {
        val value = getInt(columnName)
        return if (wasNull()) null else value
    }
}
