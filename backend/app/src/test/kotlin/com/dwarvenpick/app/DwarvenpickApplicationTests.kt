package com.dwarvenpick.app

import com.dwarvenpick.app.auth.AuthAuditEvent
import com.dwarvenpick.app.auth.AuthAuditEventStore
import com.dwarvenpick.app.auth.AuthProvider
import com.dwarvenpick.app.auth.AuthenticatedUserPrincipal
import com.dwarvenpick.app.auth.UserAccountService
import com.dwarvenpick.app.datasource.CreateDatasourceRequest
import com.dwarvenpick.app.datasource.DatasourceEngine
import com.dwarvenpick.app.datasource.DatasourceRegistryService
import com.dwarvenpick.app.datasource.TlsMode
import com.dwarvenpick.app.datasource.TlsSettings
import com.dwarvenpick.app.datasource.UpsertCredentialProfileRequest
import com.dwarvenpick.app.query.QueryCsvWriter
import com.dwarvenpick.app.query.QueryExecutionManager
import com.dwarvenpick.app.query.QueryHistoryFilter
import com.dwarvenpick.app.query.QueryHistoryRepository
import com.dwarvenpick.app.query.QueryHistorySortOrder
import com.dwarvenpick.app.query.QueryResultsExpiredException
import com.dwarvenpick.app.query.QueryRuntimeRepository
import com.dwarvenpick.app.rbac.CreateGroupRequest
import com.dwarvenpick.app.rbac.QueryAccessDeniedException
import com.dwarvenpick.app.rbac.RbacService
import com.dwarvenpick.app.rbac.UpsertDatasourceAccessRequest
import com.jayway.jsonpath.JsonPath
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.hamcrest.Matchers.containsString
import org.hamcrest.Matchers.containsStringIgnoringCase
import org.hamcrest.Matchers.hasItem
import org.hamcrest.Matchers.not
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.http.MediaType
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.MvcResult
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.request
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.UUID

@SpringBootTest(
    properties = [
        "dwarvenpick.auth.password-policy.min-length=8",
        "dwarvenpick.auth.local.allow-with-ldap=true",
        "dwarvenpick.auth.ldap.mock.enabled=true",
        "dwarvenpick.seed.postgres.host=localhost",
        "dwarvenpick.seed.postgres.port=15432",
        "dwarvenpick.seed.postgres.database=dwarvenpick",
        "dwarvenpick.seed.postgres.username=dwarvenpick",
        "dwarvenpick.seed.postgres.password=dwarvenpick",
        "dwarvenpick.auth.ldap.mock.users[0].username=ldap.user",
        "dwarvenpick.auth.ldap.mock.users[0].password=LdapUser123!",
        "dwarvenpick.auth.ldap.mock.users[0].display-name=LDAP User",
        "dwarvenpick.auth.ldap.mock.users[0].email=ldap.user@example.local",
        "dwarvenpick.auth.ldap.mock.users[0].groups[0]=ldap-analysts",
        "dwarvenpick.auth.ldap.group-sync.mapping-rules.ldap-analysts=ANALYSTS",
        "dwarvenpick.auth.ldap.user-group-mappings[0].username=LDAP.USER",
        "dwarvenpick.auth.ldap.user-group-mappings[0].groups[0]=TEMPORARY_READERS",
    ],
)
@AutoConfigureMockMvc
class DwarvenpickApplicationTests {
    @Autowired
    private lateinit var mockMvc: MockMvc

    @Autowired
    private lateinit var authAuditEventStore: AuthAuditEventStore

    @Autowired
    private lateinit var userAccountService: UserAccountService

    @Autowired
    private lateinit var rbacService: RbacService

    @Autowired
    private lateinit var datasourceRegistryService: DatasourceRegistryService

    @Autowired
    private lateinit var queryHistoryRepository: QueryHistoryRepository

    @Autowired
    private lateinit var queryExecutionManager: QueryExecutionManager

    @Autowired
    private lateinit var queryRuntimeRepository: QueryRuntimeRepository

    @BeforeEach
    fun resetState() {
        userAccountService.resetState()
        rbacService.resetState()
        authAuditEventStore.clear()
        queryHistoryRepository.clear()
    }

    @Test
    fun `api health endpoint returns up`() {
        mockMvc
            .perform(get("/api/health"))
            .andExpect(status().isOk)
            .andExpect(header().string("X-Content-Type-Options", "nosniff"))
            .andExpect(header().string("Referrer-Policy", "strict-origin-when-cross-origin"))
            .andExpect(jsonPath("$.status").value("UP"))
    }

    @Test
    fun `actuator health endpoint returns up`() {
        mockMvc
            .perform(get("/actuator/health"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("UP"))
    }

    @Test
    fun `version endpoint returns build metadata`() {
        mockMvc
            .perform(get("/api/version"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.service").isString())
            .andExpect(jsonPath("$.version").isString())
            .andExpect(jsonPath("$.artifact").isString())
            .andExpect(jsonPath("$.group").isString())
            .andExpect(jsonPath("$.buildTime").isString())
            .andExpect(jsonPath("$.sourceSha").isString())
            .andExpect(jsonPath("$.sourceRef").isString())
            .andExpect(jsonPath("$.imageTag").isString())
            .andExpect(jsonPath("$.buildTag").isString())
    }

    @Test
    fun `local login succeeds and me endpoint returns profile`() {
        val sessionCookie = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(get("/api/auth/me").cookie(*sessionCookie))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.username").value("admin"))
            .andExpect(jsonPath("$.provider").value("local"))
            .andExpect(jsonPath("$.roles", hasItem("SYSTEM_ADMIN")))
    }

    @Test
    fun `local login failure returns friendly error and logs audit event`() {
        mockMvc
            .perform(
                post("/api/auth/login")
                    .with(csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "admin",
                          "password": "wrong-password"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error").value("Invalid username or password."))

        val events = authAuditEventStore.snapshot()
        assertThat(events)
            .anyMatch { event ->
                event.type == "auth.local.login" &&
                    event.actor == "admin" &&
                    event.outcome == "failed"
            }
    }

    @Test
    fun `disabled user is blocked from login`() {
        mockMvc
            .perform(
                post("/api/auth/login")
                    .with(csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "disabled.user",
                          "password": "Disabled123!"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error").value("User account is disabled."))
    }

    @Test
    fun `admin can reset password and new password works`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/auth/admin/users/analyst/reset-password")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "newPassword": "Updated123!"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.username").value("analyst"))
            .andExpect(jsonPath("$.message").value("Password reset completed."))

        mockMvc
            .perform(
                post("/api/auth/login")
                    .with(csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "analyst",
                          "password": "Analyst123!"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isUnauthorized)

        val updatedSession = loginLocalUser("analyst", "Updated123!")
        mockMvc
            .perform(get("/api/auth/me").cookie(*updatedSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.username").value("analyst"))
    }

    @Test
    fun `ldap login auto provisions user and syncs mapped groups`() {
        val ldapSession =
            mockMvc
                .perform(
                    post("/api/auth/ldap/login")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "username": "ldap.user",
                              "password": "LdapUser123!"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andExpect(jsonPath("$.provider").value("ldap"))
                .andReturn()
                .toSessionCookies()

        mockMvc
            .perform(get("/api/auth/me").cookie(*ldapSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.username").value("ldap.user"))
            .andExpect(jsonPath("$.provider").value("ldap"))
            .andExpect(jsonPath("$.groups", hasItem("ANALYSTS")))
            .andExpect(jsonPath("$.groups", hasItem("TEMPORARY_READERS")))

        // Provisioning again must retain configured memberships while removing stale ones.
        userAccountService.addGroupMembership("ldap.user", "STALE_TEMPORARY_GROUP")
        val refreshedSession =
            mockMvc
                .perform(
                    post("/api/auth/ldap/login")
                        .with(csrf())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""{"username":"ldap.user","password":"LdapUser123!"}"""),
                ).andExpect(status().isOk)
                .andReturn()
                .toSessionCookies()
        mockMvc
            .perform(get("/api/auth/me").cookie(*refreshedSession))
            .andExpect(jsonPath("$.groups", hasItem("TEMPORARY_READERS")))
            .andExpect(jsonPath("$.groups", not(hasItem("STALE_TEMPORARY_GROUP"))))

        val events = authAuditEventStore.snapshot()
        assertThat(events)
            .anyMatch { event ->
                event.type == "auth.ldap.group_sync" &&
                    event.actor == "ldap.user" &&
                    event.outcome == "success"
            }
    }

    @Test
    fun `csrf is required for state changing requests`() {
        mockMvc
            .perform(
                post("/api/auth/login")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "admin",
                          "password": "Admin1234!"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error", containsString("CSRF")))
    }

    @Test
    fun `logout invalidates user session`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/auth/logout")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("logged_out"))

        mockMvc
            .perform(get("/api/auth/me").cookie(*adminSession))
            .andExpect(status().isUnauthorized)
    }

    @Test
    fun `admin endpoints require authentication and system admin role`() {
        mockMvc
            .perform(get("/api/admin/groups"))
            .andExpect(status().isUnauthorized)

        val analystSession = loginLocalUser("analyst", "Analyst123!")
        mockMvc
            .perform(get("/api/admin/groups").cookie(*analystSession))
            .andExpect(status().isForbidden)
    }

    @Test
    fun `audit actor options require admin and support exact filtering`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        mockMvc
            .perform(get("/api/admin/audit-events/actors").cookie(*analystSession))
            .andExpect(status().isForbidden)

        val adminSession = loginLocalUser("admin", "Admin1234!")
        listOf("review_actor", "review_actor-extra").forEach { actor ->
            authAuditEventStore.append(
                AuthAuditEvent(
                    type = "query.execute",
                    actor = actor,
                    outcome = "succeeded",
                    ipAddress = null,
                    details = emptyMap(),
                ),
            )
        }

        mockMvc
            .perform(get("/api/admin/audit-events/actors").cookie(*adminSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$", hasItem("review_actor")))
            .andExpect(jsonPath("$", hasItem("review_actor-extra")))

        mockMvc
            .perform(
                get("/api/admin/audit-events")
                    .cookie(*adminSession)
                    .queryParam("actorExact", "review_actor"),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.length()").value(1))
            .andExpect(jsonPath("$[0].actor").value("review_actor"))

        mockMvc
            .perform(
                get("/api/admin/audit-events")
                    .cookie(*adminSession)
                    .queryParam("actor", "review_actor"),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.length()").value(2))
    }

    @Test
    fun `system admin can manage groups and members`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/admin/groups")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "name": "incident-responders",
                          "description": "On-call incident responders."
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isCreated)
            .andExpect(jsonPath("$.id").value("incident-responders"))

        mockMvc
            .perform(
                post("/api/admin/groups/incident-responders/members")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "analyst"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.members", hasItem("analyst")))

        mockMvc
            .perform(
                delete("/api/admin/groups/incident-responders/members/analyst")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isOk)

        mockMvc
            .perform(
                delete("/api/admin/groups/incident-responders")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.deleted").value(true))

        mockMvc
            .perform(
                delete("/api/admin/groups/platform-admins")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isBadRequest)

        val events = authAuditEventStore.snapshot()
        assertThat(events)
            .anyMatch { event ->
                event.type == "rbac.group.create" &&
                    event.actor == "admin" &&
                    event.outcome == "success"
            }
    }

    @Test
    fun `admin can manage datasource access mappings`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                put("/api/admin/datasource-access/analytics-users/postgresql-core")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "canQuery": true,
                          "canExport": false,
                          "maxRowsPerQuery": 1000,
                          "maxRuntimeSeconds": 90,
                          "concurrencyLimit": 1,
                          "credentialProfile": "analyst-ro"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.groupId").value("analytics-users"))
            .andExpect(jsonPath("$.datasourceId").value("postgresql-core"))
            .andExpect(jsonPath("$.canQuery").value(true))
    }

    @Test
    fun `users only see permitted datasources and forbidden queries return 403`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")

        mockMvc
            .perform(get("/api/datasources").cookie(*analystSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$[0].id").value("trino-warehouse"))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].credentialProfile").value("analyst-ro"))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].readOnly").value(true))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].canExport").value(false))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].maxRowsPerQuery").value(2000))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].maxRuntimeSeconds").value(180))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].concurrencyLimit").value(2))
            .andExpect(jsonPath("$[0].credentialProfilePolicies[0].justificationMode").value("NONE"))

        mockMvc
            .perform(get("/api/datasources/profile-policies").cookie(*analystSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.entries.length()").value(1))
            .andExpect(jsonPath("$.entries[0].id").value("trino-warehouse"))
            .andExpect(jsonPath("$.entries[0].policy.credentialProfile").value("analyst-ro"))
            .andExpect(jsonPath("$.entries[0].policy.canExport").value(false))

        mockMvc
            .perform(
                post("/api/queries")
                    .with(csrf())
                    .cookie(*analystSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "datasourceId": "postgresql-core",
                          "sql": "select 1"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error").value("Datasource access denied for query execution."))

        val events = authAuditEventStore.snapshot()
        assertThat(events)
            .anyMatch { event ->
                event.type == "query.execute" &&
                    event.actor == "analyst" &&
                    event.outcome == "denied"
            }
    }

    @Test
    fun `credential profile override allows system admins to select profile and enforces readOnly rules when configured`() {
        val datasourceId =
            datasourceRegistryService
                .createDatasource(
                    CreateDatasourceRequest(
                        name = "starrocks-adhoc-dev",
                        engine = DatasourceEngine.STARROCKS,
                        host = "localhost",
                        port = 9030,
                        driverId = "starrocks-mysql",
                        tls = TlsSettings(mode = TlsMode.DISABLE),
                    ),
                ).id

        datasourceRegistryService.upsertCredentialProfile(
            datasourceId,
            "read-only",
            UpsertCredentialProfileRequest(
                username = "reader",
                password = "reader-password",
            ),
        )
        datasourceRegistryService.upsertCredentialProfile(
            datasourceId,
            "read-write",
            UpsertCredentialProfileRequest(
                username = "writer",
                password = "writer-password",
            ),
        )

        rbacService.createGroup(CreateGroupRequest(name = "ldap-data-systems-airflow-admin"))
        rbacService.createGroup(CreateGroupRequest(name = "ldap-data-systems-airflow-viewer"))

        rbacService.upsertDatasourceAccess(
            groupId = "ldap-data-systems-airflow-viewer",
            datasourceId = datasourceId,
            request =
                UpsertDatasourceAccessRequest(
                    credentialProfile = "read-only",
                    canQuery = true,
                    canExport = false,
                    readOnly = true,
                ),
        )

        rbacService.upsertDatasourceAccess(
            groupId = "ldap-data-systems-airflow-admin",
            datasourceId = datasourceId,
            request =
                UpsertDatasourceAccessRequest(
                    credentialProfile = "read-write",
                    canQuery = true,
                    canExport = true,
                    readOnly = false,
                ),
        )

        val systemAdmin =
            AuthenticatedUserPrincipal(
                username = "admin",
                displayName = "Administrator",
                email = null,
                provider = AuthProvider.LOCAL,
                roles = setOf("SYSTEM_ADMIN", "USER"),
                groups = emptySet(),
            )

        val readOnlyPolicy = rbacService.resolveQueryAccessPolicy(systemAdmin, datasourceId, "read-only")
        assertThat(readOnlyPolicy.credentialProfile).isEqualTo("read-only")
        assertThat(readOnlyPolicy.readOnly).isTrue()

        val readWritePolicy = rbacService.resolveQueryAccessPolicy(systemAdmin, datasourceId, "read-write")
        assertThat(readWritePolicy.credentialProfile).isEqualTo("read-write")
        assertThat(readWritePolicy.readOnly).isFalse()

        val viewer =
            AuthenticatedUserPrincipal(
                username = "ldap.user",
                displayName = "LDAP User",
                email = "ldap.user@example.local",
                provider = AuthProvider.LDAP,
                roles = setOf("USER"),
                groups = setOf("ldap-data-systems-airflow-viewer"),
            )

        val viewerPolicy = rbacService.resolveQueryAccessPolicy(viewer, datasourceId, "read-only")
        assertThat(viewerPolicy.credentialProfile).isEqualTo("read-only")
        assertThat(viewerPolicy.readOnly).isTrue()

        assertThrows(QueryAccessDeniedException::class.java) {
            rbacService.resolveQueryAccessPolicy(viewer, datasourceId, "read-write")
        }
    }

    @Test
    fun `allowed datasource query returns queued response`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")

        mockMvc
            .perform(
                post("/api/queries")
                    .with(csrf())
                    .cookie(*analystSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "datasourceId": "trino-warehouse",
                          "sql": "select 1"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("QUEUED"))
            .andExpect(jsonPath("$.datasourceId").value("trino-warehouse"))
            .andExpect(jsonPath("$.queryHash").isString)
    }

    @Test
    fun `profile discovery continues within a connection and respects its filter`() {
        val admin = loginLocalUser("admin", "Admin1234!")
        val connection =
            datasourceRegistryService
                .createDatasource(
                    CreateDatasourceRequest(
                        name = "profile discovery fixture",
                        engine = DatasourceEngine.POSTGRESQL,
                        host = "localhost",
                        driverId = "postgres-default",
                    ),
                ).id
        repeat(13) { index ->
            datasourceRegistryService.upsertCredentialProfile(
                connection,
                "profile-${index.toString().padStart(2, '0')}",
                UpsertCredentialProfileRequest(username = "reader", password = "test-password"),
            )
        }
        val endpoint = "/api/datasources/profile-policies"
        mockMvc
            .perform(get(endpoint).cookie(*admin).queryParam("connection", connection))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.entries.length()").value(12))
            .andExpect(jsonPath("$.entries[0].id").value(connection))
            .andExpect(jsonPath("$.entries[0].policy.credentialProfile").value("profile-00"))
            .andExpect(jsonPath("$.nextCursor.datasourceId").value(connection))
            .andExpect(jsonPath("$.nextCursor.credentialProfile").value("profile-11"))
        mockMvc
            .perform(
                get(endpoint)
                    .cookie(*admin)
                    .queryParam("connection", connection)
                    .queryParam("afterDatasourceId", connection)
                    .queryParam("afterCredentialProfile", "profile-11"),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.entries.length()").value(1))
            .andExpect(jsonPath("$.entries[0].policy.credentialProfile").value("profile-12"))
            .andExpect(jsonPath("$.nextCursor").doesNotExist())
    }

    @Test
    fun `read only submission checks the effective profile and blocks scripts`() {
        val admin = loginLocalUser("admin", "Admin1234!")
        val analyst = loginLocalUser("analyst", "Analyst123!")
        val endpoint = "/api/queries/read-only"

        fun submit(
            session: Array<Cookie>,
            profile: String,
            sql: String,
        ) = mockMvc.perform(
            post(endpoint)
                .with(csrf())
                .cookie(*session)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"datasourceId":"trino-warehouse","credentialProfile":"$profile","sql":"$sql"}"""),
        )

        submit(admin, "admin-ro", "SELECT 1").andExpect(status().isForbidden)
        submit(analyst, "analyst-ro", "UPDATE a_table SET value = 1").andExpect(status().isForbidden)
        submit(analyst, "analyst-ro", "SELECT 1; SELECT 2").andExpect(status().isBadRequest)
        submit(analyst, "", "SELECT 1").andExpect(status().isBadRequest)
    }

    @Test
    fun `single statement route enforces profile access and scopes replay to its own submissions`() {
        val admin = loginLocalUser("admin", "Admin1234!")
        val analyst = loginLocalUser("analyst", "Analyst123!")
        val endpoint = "/api/queries/single-statement"
        val key = UUID.randomUUID().toString()

        fun submit(
            session: Array<Cookie>,
            profile: String,
            sql: String,
            route: String = endpoint,
        ) = mockMvc.perform(
            post(route)
                .with(csrf())
                .cookie(*session)
                .header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"datasourceId":"trino-warehouse","credentialProfile":"$profile","sql":"$sql","justification":"TEST-42"}""",
                ),
        )

        val sql = "UPDATE test_table SET value = 1"
        submit(admin, "", sql).andExpect(status().isBadRequest)
        submit(analyst, "admin-ro", sql).andExpect(status().isForbidden)
        submit(analyst, "analyst-ro", sql).andExpect(status().isForbidden)
        submit(admin, "admin-ro", "$sql; $sql").andExpect(status().isBadRequest)

        val standard = submit(admin, "admin-ro", sql, "/api/queries").andExpect(status().isOk).andReturn()
        val single = submit(admin, "admin-ro", sql).andExpect(status().isOk).andReturn()
        val executionId = jsonPathValue(single, "$.executionId")
        assertThat(executionId).isNotEqualTo(jsonPathValue(standard, "$.executionId"))
        submit(admin, "admin-ro", sql).andExpect(status().isOk).andExpect(jsonPath("$.executionId").value(executionId))
        submit(admin, "admin-ro", "UPDATE test_table SET value = 2").andExpect(status().isConflict)
    }

    @Test
    fun `read only request key recovers only the same read only execution`() {
        val analyst = loginLocalUser("analyst", "Analyst123!")
        val endpoint = "/api/queries/read-only"
        val key = UUID.randomUUID().toString()

        fun submit(
            route: String,
            sql: String = "SELECT 1",
        ) = mockMvc.perform(
            post(route)
                .with(csrf())
                .cookie(*analyst)
                .header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"datasourceId":"trino-warehouse","credentialProfile":"analyst-ro","sql":"$sql"}"""),
        )

        val otherRoute = submit("/api/queries/single-statement").andExpect(status().isOk).andReturn()
        val readOnly = submit(endpoint).andExpect(status().isOk).andReturn()
        val executionId = jsonPathValue(readOnly, "$.executionId")
        assertThat(executionId).isNotEqualTo(jsonPathValue(otherRoute, "$.executionId"))
        submit(endpoint).andExpect(status().isOk).andExpect(jsonPath("$.executionId").value(executionId))
        submit(endpoint, "SELECT 2").andExpect(status().isConflict)
    }

    @Test
    fun `read only submission uses the effective profile execution limits`() {
        val analyst = loginLocalUser("analyst", "Analyst123!")
        val request =
            """
            {"datasourceId":"trino-warehouse","credentialProfile":"analyst-ro","sql":"SELECT generate_series(1,101)"}
            """.trimIndent()
        val submitted =
            mockMvc
                .perform(
                    post("/api/queries/read-only")
                        .with(csrf())
                        .cookie(*analyst)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(request),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitted, "$.executionId")
        assertThat(waitForExecutionTerminalStatus(analyst, executionId)).isEqualTo("SUCCEEDED")
        mockMvc
            .perform(get("/api/queries/$executionId").cookie(*analyst))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.maxRowsPerQuery").value(2000))
            .andExpect(jsonPath("$.maxRuntimeSeconds").value(180))
            .andExpect(jsonPath("$.rowCount").value(101))
            .andExpect(jsonPath("$.rowLimitReached").value(false))
        mockMvc
            .perform(get("/api/queries/$executionId/results").cookie(*analyst).queryParam("pageSize", "10"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.rows.length()").value(10))
            .andExpect(jsonPath("$.nextPageToken").isString)
    }

    @Test
    fun `query status and paginated results endpoints work for successful execution`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*analystSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select generate_series(1,25)"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        val finalStatus = waitForExecutionTerminalStatus(analystSession, executionId)
        assertThat(finalStatus).isEqualTo("SUCCEEDED")

        mockMvc
            .perform(get("/api/queries/$executionId").cookie(*analystSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.rowCount").value(25))
            .andExpect(jsonPath("$.maxExportRows").value(5000))

        val firstPage =
            mockMvc
                .perform(
                    get("/api/queries/$executionId/results")
                        .cookie(*analystSession)
                        .queryParam("pageSize", "10"),
                ).andExpect(status().isOk)
                .andExpect(jsonPath("$.rows.length()").value(10))
                .andExpect(jsonPath("$.nextPageToken").isString)
                .andReturn()
        val nextPageToken = jsonPathValue(firstPage, "$.nextPageToken")

        mockMvc
            .perform(
                get("/api/queries/$executionId/results")
                    .cookie(*analystSession)
                    .queryParam("pageSize", "10")
                    .queryParam("pageToken", nextPageToken),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.rows.length()").value(10))
            .andExpect(jsonPath("$.rows[0][0]").value("11"))
    }

    @Test
    fun `query csv export streams result rows`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select generate_series(1,3)"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        val finalStatus = waitForExecutionTerminalStatus(adminSession, executionId)
        assertThat(finalStatus).isEqualTo("SUCCEEDED")

        val exportRequest =
            mockMvc
                .perform(get("/api/queries/$executionId/export.csv").cookie(*adminSession))
                .andExpect(request().asyncStarted())
                .andReturn()
        exportRequest.getAsyncResult(5_000)
        val exportResult =
            mockMvc
                .perform(asyncDispatch(exportRequest))
                .andExpect(status().isOk)
                .andExpect(header().string("Content-Disposition", containsString("query-$executionId.csv")))
                .andReturn()
        assertThat(exportResult.response.contentType).isEqualTo("text/csv")
        assertThat(exportResult.response.contentAsString).isEqualTo("generate_series\n1\n2\n3\n")

        val exportWithoutHeadersPayload =
            queryExecutionManager.prepareCsvExport(
                actor = "admin",
                isSystemAdmin = true,
                executionId = executionId,
                includeHeaders = false,
                maxExportRows = 5000,
            )
        val exportWithoutHeadersOutput = ByteArrayOutputStream()
        try {
            QueryCsvWriter.writeCsv(
                outputStream = exportWithoutHeadersOutput,
                columns = exportWithoutHeadersPayload.columns,
                rows = exportWithoutHeadersPayload.rows,
                includeHeaders = exportWithoutHeadersPayload.includeHeaders,
            )
        } finally {
            queryExecutionManager.completeCsvExport(executionId)
        }
        assertThat(String(exportWithoutHeadersOutput.toByteArray(), Charsets.UTF_8)).isEqualTo("1\n2\n3\n")

        ageLiveExecution(executionId, Instant.now().minusSeconds(3_600))
        queryExecutionManager.cleanupExpiredSessions()
        assertThrows(QueryResultsExpiredException::class.java) {
            queryExecutionManager.prepareCsvExport(
                actor = "admin",
                isSystemAdmin = true,
                executionId = executionId,
                includeHeaders = true,
                maxExportRows = 5000,
            )
        }
    }

    @Test
    fun `query csv export denial streams csv error`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*analystSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select 1"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        val finalStatus = waitForExecutionTerminalStatus(analystSession, executionId)
        assertThat(finalStatus).isEqualTo("SUCCEEDED")

        val exportResult =
            mockMvc
                .perform(get("/api/queries/$executionId/export.csv").cookie(*analystSession))
                .andExpect(status().isForbidden)
                .andReturn()
        assertThat(exportResult.response.contentType).isEqualTo("text/csv")
        assertThat(exportResult.response.contentAsString).contains("Datasource export access denied")
    }

    @Test
    fun `query csv export follows the credential profile used by the execution`() {
        datasourceRegistryService.upsertCredentialProfile(
            datasourceId = "trino-warehouse",
            profileId = "export-ro",
            request =
                UpsertCredentialProfileRequest(
                    username = "trino",
                    password = "",
                    description = "Export-enabled test profile.",
                ),
        )
        rbacService.createGroup(CreateGroupRequest(name = "analytics-exporters"))
        rbacService.addMember("analytics-exporters", "analyst")
        rbacService.upsertDatasourceAccess(
            groupId = "analytics-exporters",
            datasourceId = "trino-warehouse",
            request =
                UpsertDatasourceAccessRequest(
                    credentialProfile = "export-ro",
                    canQuery = true,
                    canExport = true,
                    readOnly = true,
                ),
        )

        val analystSession = loginLocalUser("analyst", "Analyst123!")
        val deniedExecutionId = submitProfileQuery(analystSession, "analyst-ro")
        assertThat(waitForExecutionTerminalStatus(analystSession, deniedExecutionId)).isEqualTo("SUCCEEDED")

        val deniedExportResult =
            mockMvc
                .perform(get("/api/queries/$deniedExecutionId/export.csv").cookie(*analystSession))
                .andExpect(status().isForbidden)
                .andReturn()
        assertThat(deniedExportResult.response.contentAsString).contains("Datasource export access denied")

        val allowedExecutionId = submitProfileQuery(analystSession, "export-ro")
        assertThat(waitForExecutionTerminalStatus(analystSession, allowedExecutionId)).isEqualTo("SUCCEEDED")

        val allowedExportRequest =
            mockMvc
                .perform(get("/api/queries/$allowedExecutionId/export.csv").cookie(*analystSession))
                .andExpect(request().asyncStarted())
                .andReturn()
        allowedExportRequest.getAsyncResult(5_000)
        val allowedExportResult =
            mockMvc
                .perform(asyncDispatch(allowedExportRequest))
                .andExpect(status().isOk)
                .andReturn()
        assertThat(allowedExportResult.response.contentAsString).isEqualTo("generate_series\n1\n2\n")

        val exportEvents = authAuditEventStore.snapshot().filter { event -> event.type == "query.export" }
        assertThat(exportEvents)
            .anyMatch { event ->
                event.outcome == "denied" &&
                    event.details["executionId"] == deniedExecutionId &&
                    event.details["credentialProfile"] == "analyst-ro"
            }.anyMatch { event ->
                event.outcome == "success" &&
                    event.details["executionId"] == allowedExecutionId &&
                    event.details["credentialProfile"] == "export-ro"
            }
    }

    @Test
    fun `active csv export keeps live rows through cleanup`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select generate_series(1,2)"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        val finalStatus = waitForExecutionTerminalStatus(adminSession, executionId)
        assertThat(finalStatus).isEqualTo("SUCCEEDED")

        val payload =
            queryExecutionManager.prepareCsvExport(
                actor = "admin",
                isSystemAdmin = true,
                executionId = executionId,
                includeHeaders = true,
                maxExportRows = 5000,
            )
        queryExecutionManager.startCsvExport(executionId)
        ageLiveExecution(executionId, Instant.now().minusSeconds(3_600))
        queryExecutionManager.cleanupExpiredSessions()

        val outputStream = ByteArrayOutputStream()
        try {
            QueryCsvWriter.writeCsv(
                outputStream = outputStream,
                columns = payload.columns,
                rows = payload.rows,
                includeHeaders = payload.includeHeaders,
            )
        } finally {
            queryExecutionManager.completeCsvExport(executionId)
        }
        assertThat(String(outputStream.toByteArray(), Charsets.UTF_8)).isEqualTo("generate_series\n1\n2\n")
    }

    @Test
    fun `query history endpoint returns persisted execution records`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*analystSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select generate_series(1,3)",
                              "defaultSchema": "Viper2"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        val finalStatus = waitForExecutionTerminalStatus(analystSession, executionId)
        assertThat(finalStatus).isEqualTo("SUCCEEDED")
        assertThat(
            queryHistoryRepository
                .list(
                    QueryHistoryFilter(
                        actor = "analyst",
                        isSystemAdmin = false,
                        datasourceId = null,
                        status = null,
                        from = null,
                        to = null,
                        limit = 1,
                        offset = 0,
                        actorFilter = null,
                        sortOrder = QueryHistorySortOrder.NEWEST,
                    ),
                ).single()
                .defaultSchema,
        ).isEqualTo("Viper2")

        mockMvc
            .perform(
                get("/api/queries/history")
                    .cookie(*analystSession)
                    .queryParam("limit", "1")
                    .queryParam("offset", "0")
                    .queryParam("includeTotal", "true")
                    .queryParam("sort", "newest"),
            ).andExpect(status().isOk)
            .andExpect(header().exists("X-Total-Count"))
            .andExpect(jsonPath("$[0].executionId").value(executionId))
            .andExpect(jsonPath("$[0].queryText").value("select generate_series(1,3)"))
            .andExpect(jsonPath("$[0].queryTextRedacted").value(false))
            .andExpect(jsonPath("$[0].rowCount").value(3))
            .andExpect(jsonPath("$[0].defaultSchema").value("Viper2"))

        mockMvc
            .perform(get("/api/queries/history/actors").cookie(*analystSession))
            .andExpect(status().isForbidden)

        val adminSession = loginLocalUser("admin", "Admin1234!")
        mockMvc
            .perform(get("/api/queries/history/actors").cookie(*adminSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$", hasItem("analyst")))
    }

    @Test
    fun `cancel endpoint transitions execution to canceled and results are unavailable`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        val submitResult =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*analystSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "sql": "select pg_sleep(5)"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()
        val executionId = jsonPathValue(submitResult, "$.executionId")

        mockMvc
            .perform(
                post("/api/queries/$executionId/cancel")
                    .with(csrf())
                    .cookie(*analystSession),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("CANCELED"))

        val finalStatus = waitForExecutionTerminalStatus(analystSession, executionId)
        assertThat(finalStatus).isEqualTo("CANCELED")

        mockMvc
            .perform(get("/api/queries/$executionId/results").cookie(*analystSession))
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error", containsStringIgnoringCase("canceled")))
    }

    @Test
    fun `query concurrency limits are enforced per user`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")

        val firstExecutionId =
            jsonPathValue(
                mockMvc
                    .perform(
                        post("/api/queries")
                            .with(csrf())
                            .cookie(*analystSession)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(
                                """
                                {
                                  "datasourceId": "trino-warehouse",
                                  "sql": "select pg_sleep(3)"
                                }
                                """.trimIndent(),
                            ),
                    ).andExpect(status().isOk)
                    .andReturn(),
                "$.executionId",
            )
        val secondExecutionId =
            jsonPathValue(
                mockMvc
                    .perform(
                        post("/api/queries")
                            .with(csrf())
                            .cookie(*analystSession)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(
                                """
                                {
                                  "datasourceId": "trino-warehouse",
                                  "sql": "select pg_sleep(3)"
                                }
                                """.trimIndent(),
                            ),
                    ).andExpect(status().isOk)
                    .andReturn(),
                "$.executionId",
            )

        mockMvc
            .perform(
                post("/api/queries")
                    .with(csrf())
                    .cookie(*analystSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "datasourceId": "trino-warehouse",
                          "sql": "select pg_sleep(3)"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isTooManyRequests)
            .andExpect(jsonPath("$.error", containsString("Concurrent query limit reached")))

        mockMvc
            .perform(post("/api/queries/$firstExecutionId/cancel").with(csrf()).cookie(*analystSession))
            .andExpect(status().isOk)
        mockMvc
            .perform(post("/api/queries/$secondExecutionId/cancel").with(csrf()).cookie(*analystSession))
            .andExpect(status().isOk)
    }

    @Test
    fun `query status events endpoint is available to authenticated users`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")

        mockMvc
            .perform(get("/api/queries/events").cookie(*analystSession))
            .andExpect(status().isOk)
    }

    @Test
    fun `system admin can manage datasource catalog and encrypted credential profiles`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/admin/datasource-management")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "name": "MySQL Sandbox",
                          "engine": "MYSQL",
                          "host": "localhost",
                          "port": 3306,
                          "database": "sandbox",
                          "driverId": "mysql-default",
                          "pool": {
                            "maximumPoolSize": 2,
                            "minimumIdle": 1,
                            "connectionTimeoutMs": 1000,
                            "idleTimeoutMs": 2000
                          },
                          "tls": {
                            "mode": "DISABLE",
                            "verifyServerCertificate": false,
                            "allowSelfSigned": true
                          }
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isCreated)
            .andExpect(jsonPath("$.id").value("mysql-sandbox"))

        mockMvc
            .perform(
                put("/api/admin/datasource-management/mysql-sandbox/credentials/admin-ro")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "sandbox_reader",
                          "password": "SuperSecret123!",
                          "description": "Sandbox read profile"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.profileId").value("admin-ro"))
            .andExpect(jsonPath("$.encryptionKeyId").value("v1"))

        val encrypted = datasourceRegistryService.encryptedPasswordForProfile("mysql-sandbox", "admin-ro")
        assertThat(encrypted).isNotBlank()
        assertThat(encrypted).doesNotContain("SuperSecret123!")
    }

    @Test
    fun `connection test endpoint enforces role and returns sanitized failure`() {
        val analystSession = loginLocalUser("analyst", "Analyst123!")
        mockMvc
            .perform(
                post("/api/datasources/postgresql-core/test-connection")
                    .with(csrf())
                    .cookie(*analystSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "credentialProfile": "admin-ro",
                          "validationQuery": "SELECT 1"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isForbidden)

        val adminSession = loginLocalUser("admin", "Admin1234!")
        mockMvc
            .perform(
                post("/api/datasources/postgresql-core/test-connection")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "credentialProfile": "admin-ro",
                          "validationQuery": "SELECT 1"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error", containsString("Failed to initialize pool")))
    }

    @Test
    fun `vertica connection test returns actionable error when external driver is missing`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/admin/datasource-management")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "name": "Vertica Lake",
                          "engine": "VERTICA",
                          "host": "vertica.local",
                          "port": 5433,
                          "database": "lake",
                          "driverId": "vertica-external"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error", containsString("Driver")))
    }

    @Test
    fun `system admin can list drivers and reencrypt credential profiles`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(get("/api/admin/drivers").cookie(*adminSession))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$[0].driverId").isString())
            .andExpect(jsonPath("$[0].engine").isString())
            .andExpect(jsonPath("$[0].message").isString())

        mockMvc
            .perform(
                post("/api/admin/datasource-management/credentials/reencrypt")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.updatedProfiles").isNumber)
            .andExpect(jsonPath("$.activeKeyId").value("v1"))
    }

    @Test
    fun `system admin can update and delete managed datasource entries`() {
        val adminSession = loginLocalUser("admin", "Admin1234!")

        mockMvc
            .perform(
                post("/api/admin/datasource-management")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "name": "MariaDB Sales",
                          "engine": "MARIADB",
                          "host": "localhost",
                          "port": 3306,
                          "database": "sales",
                          "driverId": "mariadb-default"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isCreated)
            .andExpect(jsonPath("$.id").value("mariadb-sales"))

        mockMvc
            .perform(
                patch("/api/admin/datasource-management/mariadb-sales")
                    .with(csrf())
                    .cookie(*adminSession)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "host": "mariadb.internal",
                          "port": 3307,
                          "database": "sales_analytics"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.host").value("mariadb.internal"))
            .andExpect(jsonPath("$.port").value(3307))
            .andExpect(jsonPath("$.database").value("sales_analytics"))

        mockMvc
            .perform(
                delete("/api/admin/datasource-management/mariadb-sales")
                    .with(csrf())
                    .cookie(*adminSession),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.deleted").value(true))
    }

    private fun loginLocalUser(
        username: String,
        password: String,
    ): Array<Cookie> =
        mockMvc
            .perform(
                post("/api/auth/login")
                    .with(csrf())
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "username": "$username",
                          "password": "$password"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isOk)
            .andReturn()
            .toSessionCookies()

    private fun submitProfileQuery(
        sessionCookie: Array<Cookie>,
        credentialProfile: String,
    ): String {
        val result =
            mockMvc
                .perform(
                    post("/api/queries")
                        .with(csrf())
                        .cookie(*sessionCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(
                            """
                            {
                              "datasourceId": "trino-warehouse",
                              "credentialProfile": "$credentialProfile",
                              "sql": "select generate_series(1,2)"
                            }
                            """.trimIndent(),
                        ),
                ).andExpect(status().isOk)
                .andReturn()

        return jsonPathValue(result, "$.executionId")
    }

    private fun waitForExecutionTerminalStatus(
        sessionCookie: Array<Cookie>,
        executionId: String,
        timeoutMs: Long = 6000,
    ): String {
        val start = System.currentTimeMillis()
        while (System.currentTimeMillis() - start < timeoutMs) {
            val result =
                mockMvc
                    .perform(get("/api/queries/$executionId").cookie(*sessionCookie))
                    .andExpect(status().isOk)
                    .andReturn()
            val status = jsonPathValue(result, "$.status")
            if (status == "SUCCEEDED" || status == "FAILED" || status == "CANCELED") {
                return status
            }

            Thread.sleep(100)
        }

        throw AssertionError("Timed out waiting for terminal query status for execution $executionId")
    }

    private fun jsonPathValue(
        result: MvcResult,
        path: String,
    ): String = JsonPath.parse(result.response.contentAsString).read(path)

    @Suppress("UNCHECKED_CAST")
    private fun ageLiveExecution(
        executionId: String,
        lastAccessedAt: Instant,
    ) {
        val executionsField =
            QueryExecutionManager::class.java.getDeclaredField("executions").apply {
                isAccessible = true
            }
        val executions = executionsField.get(queryExecutionManager) as Map<String, Any>
        val record = executions[executionId] ?: throw AssertionError("Expected live execution $executionId")
        val lastAccessedField =
            record.javaClass.getDeclaredField("lastAccessedAt").apply {
                isAccessible = true
            }
        lastAccessedField.set(record, lastAccessedAt)
        queryRuntimeRepository.updateLastAccessed(executionId, lastAccessedAt)
    }

    private fun MvcResult.toSessionCookies(): Array<Cookie> {
        val sessionCookies =
            response.cookies
                .asSequence()
                .filter { cookie -> cookie.name == "SESSION" || cookie.name == "JSESSIONID" }
                .toList()
                .toTypedArray()

        if (sessionCookies.isEmpty()) {
            throw AssertionError("Expected authenticated session cookie.")
        }

        return sessionCookies
    }
}
