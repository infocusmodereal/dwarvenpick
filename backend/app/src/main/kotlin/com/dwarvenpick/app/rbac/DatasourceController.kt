package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.auth.AuthenticatedPrincipalResolver
import com.dwarvenpick.app.auth.ErrorResponse
import com.dwarvenpick.app.datasource.SchemaBrowserSelection
import com.dwarvenpick.app.datasource.SchemaBrowserService
import com.dwarvenpick.app.datasource.SchemaBrowserStreamService
import com.dwarvenpick.app.datasource.SchemaBrowserTable
import com.dwarvenpick.app.datasource.SchemaBrowserUnavailableException
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.security.core.Authentication
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody
import java.util.Locale

@RestController
@RequestMapping("/api/datasources")
class DatasourceController(
    private val rbacService: RbacService,
    private val effectiveDatasourcePolicyService: EffectiveDatasourcePolicyService,
    private val schemaBrowserService: SchemaBrowserService,
    private val schemaBrowserStreamService: SchemaBrowserStreamService,
    private val authenticatedPrincipalResolver: AuthenticatedPrincipalResolver,
) {
    @GetMapping
    fun listPermittedDatasources(authentication: Authentication): List<DatasourceResponse> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return effectiveDatasourcePolicyService.listPermittedDatasources(principal)
    }

    @GetMapping("/profile-policies")
    fun listPermittedProfilePage(
        @RequestParam(required = false) connection: String?,
        @RequestParam(required = false) afterDatasourceId: String?,
        @RequestParam(required = false) afterCredentialProfile: String?,
        authentication: Authentication,
    ): DatasourceProfilePage {
        val cursor =
            when {
                afterDatasourceId == null && afterCredentialProfile == null -> null
                afterDatasourceId.isNullOrBlank() || afterCredentialProfile.isNullOrBlank() ->
                    throw ResponseStatusException(HttpStatus.BAD_REQUEST, "A profile cursor requires a connection ID and profile.")
                else -> DatasourceProfileCursor(afterDatasourceId, afterCredentialProfile)
            }
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return effectiveDatasourcePolicyService.listPermittedProfilePage(principal, connection, cursor)
    }

    @GetMapping("/{datasourceId}/schema-browser", params = ["stream=true"])
    fun streamSchemaBrowser(
        @PathVariable datasourceId: String,
        @RequestParam(required = false, defaultValue = "false") refresh: Boolean,
        @RequestParam(defaultValue = "true") includeColumns: Boolean,
        @RequestParam(required = false) schema: String?,
        @RequestParam(required = false) table: String?,
        @RequestParam(defaultValue = "false") schemasOnly: Boolean,
        @RequestParam(required = false) search: String?,
        authentication: Authentication,
    ): ResponseEntity<StreamingResponseBody> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        if (!rbacService.canUserQuery(principal, datasourceId)) {
            throw ResponseStatusException(HttpStatus.FORBIDDEN, "Datasource access denied for schema browser.")
        }
        val policy =
            try {
                rbacService.resolveQueryAccessPolicy(principal, datasourceId)
            } catch (ex: DatasourceNotFoundException) {
                throw ResponseStatusException(HttpStatus.NOT_FOUND, "Datasource not found.")
            } catch (ex: QueryAccessDeniedException) {
                throw ResponseStatusException(HttpStatus.FORBIDDEN, "Datasource access denied for schema browser.")
            }
        val selection =
            try {
                schemaSelection(includeColumns, schema, table, schemasOnly, search)
            } catch (exception: IllegalArgumentException) {
                throw ResponseStatusException(HttpStatus.BAD_REQUEST, exception.message)
            }
        return ResponseEntity
            .ok()
            .header("Content-Type", "application/json")
            .header("Cache-Control", "no-store")
            .header("X-Accel-Buffering", "no")
            .body(schemaBrowserStreamService.stream(datasourceId, policy.credentialProfile, refresh, selection))
    }

    @GetMapping("/{datasourceId}/schema-browser", params = ["stream!=true"])
    fun schemaBrowser(
        @PathVariable datasourceId: String,
        @RequestParam(required = false, defaultValue = "false") refresh: Boolean,
        @RequestParam(defaultValue = "true") includeColumns: Boolean,
        @RequestParam(required = false) schema: String?,
        @RequestParam(required = false) table: String?,
        @RequestParam(defaultValue = "false") schemasOnly: Boolean,
        @RequestParam(required = false) search: String?,
        authentication: Authentication,
    ): ResponseEntity<Any> =
        fetchSchemaBrowser(datasourceId, authentication, refresh) {
            schemaSelection(includeColumns, schema, table, schemasOnly, search)
        }

    @GetMapping("/{datasourceId}/schema-browser/profile")
    fun schemaBrowserForProfile(
        @PathVariable datasourceId: String,
        @RequestParam credentialProfile: String,
        @RequestParam(defaultValue = "true") includeColumns: Boolean,
        @RequestParam(required = false) schema: String?,
        @RequestParam(required = false) table: String?,
        @RequestParam(defaultValue = "false") schemasOnly: Boolean,
        @RequestParam(required = false) search: String?,
        authentication: Authentication,
    ): ResponseEntity<Any> =
        fetchSchemaBrowser(datasourceId, authentication, refresh = false, requestedProfile = credentialProfile) {
            schemaSelection(includeColumns, schema, table, schemasOnly, search)
        }

    private fun fetchSchemaBrowser(
        datasourceId: String,
        authentication: Authentication,
        refresh: Boolean,
        requestedProfile: String? = null,
        selection: () -> SchemaBrowserSelection,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return try {
            if (!rbacService.canUserQuery(principal, datasourceId)) {
                throw QueryAccessDeniedException("Datasource access denied for schema browser.")
            }

            require(requestedProfile == null || requestedProfile.isNotBlank()) {
                "An explicit credential profile is required."
            }
            val policy =
                if (requestedProfile == null) {
                    rbacService.resolveQueryAccessPolicy(principal, datasourceId)
                } else {
                    rbacService.resolveQueryAccessPolicy(principal, datasourceId, requestedProfile)
                }
            val response =
                schemaBrowserService.fetchSchema(
                    datasourceId = datasourceId,
                    credentialProfile = policy.credentialProfile,
                    refresh = refresh,
                    selection = selection(),
                )
            ResponseEntity.ok(response)
        } catch (ex: DatasourceNotFoundException) {
            ResponseEntity
                .status(HttpStatus.NOT_FOUND)
                .body(ErrorResponse(ex.message ?: "Datasource not found."))
        } catch (ex: QueryAccessDeniedException) {
            ResponseEntity
                .status(HttpStatus.FORBIDDEN)
                .body(ErrorResponse(ex.message ?: "Datasource access denied."))
        } catch (ex: SchemaBrowserUnavailableException) {
            ResponseEntity
                .status(HttpStatus.BAD_GATEWAY)
                .body(
                    ErrorResponse(
                        ex.message ?: "Unable to connect to datasource for schema browser.",
                    ),
                )
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.badRequest().body(ErrorResponse(ex.message ?: "Bad request."))
        } catch (ex: Exception) {
            ResponseEntity
                .status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(ErrorResponse("Unable to load schema browser data right now."))
        }
    }

    private fun schemaSelection(
        includeColumns: Boolean,
        schema: String?,
        table: String?,
        schemasOnly: Boolean,
        search: String?,
    ): SchemaBrowserSelection =
        SchemaBrowserSelection(
            includeColumns = includeColumns,
            table = table?.let { SchemaBrowserTable(requireNotNull(schema) { "A table requires a schema." }, it) },
            schema = schema.takeIf { table == null },
            schemasOnly = schemasOnly,
            search = search?.trim()?.lowercase(Locale.ROOT),
        )
}
