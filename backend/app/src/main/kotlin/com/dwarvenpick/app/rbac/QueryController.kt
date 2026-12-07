package com.dwarvenpick.app.rbac

import com.dwarvenpick.app.auth.AuthAuditEvent
import com.dwarvenpick.app.auth.AuthAuditLogger
import com.dwarvenpick.app.auth.AuthenticatedPrincipalResolver
import com.dwarvenpick.app.auth.ErrorResponse
import com.dwarvenpick.app.controlplane.DatasourcePauseService
import com.dwarvenpick.app.datasource.DriverNotAvailableException
import com.dwarvenpick.app.datasource.ForbiddenNetworkTargetException
import com.dwarvenpick.app.query.QueryAdmissionUnavailableException
import com.dwarvenpick.app.query.QueryConcurrencyLimitException
import com.dwarvenpick.app.query.QueryCsvWriter
import com.dwarvenpick.app.query.QueryExecutionForbiddenException
import com.dwarvenpick.app.query.QueryExecutionManager
import com.dwarvenpick.app.query.QueryExecutionNotFoundException
import com.dwarvenpick.app.query.QueryExecutionProperties
import com.dwarvenpick.app.query.QueryExecutionRequest
import com.dwarvenpick.app.query.QueryExecutionStatus
import com.dwarvenpick.app.query.QueryExportLimitExceededException
import com.dwarvenpick.app.query.QueryHistoryFilter
import com.dwarvenpick.app.query.QueryHistoryPosition
import com.dwarvenpick.app.query.QueryHistorySearchRequest
import com.dwarvenpick.app.query.QueryHistorySortOrder
import com.dwarvenpick.app.query.QueryIdempotencyConflictException
import com.dwarvenpick.app.query.QueryInvalidPageTokenException
import com.dwarvenpick.app.query.QueryJustificationRequiredException
import com.dwarvenpick.app.query.QueryReadOnlyViolationException
import com.dwarvenpick.app.query.QueryResultsExpiredException
import com.dwarvenpick.app.query.QueryResultsNotReadyException
import com.dwarvenpick.app.query.QueryResultsRequest
import com.dwarvenpick.app.query.QuerySubmissionMode
import com.dwarvenpick.app.query.QueryValidationRequest
import com.dwarvenpick.app.query.QueryValidationService
import io.micrometer.core.instrument.MeterRegistry
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Valid
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.security.core.Authentication
import org.springframework.validation.annotation.Validated
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody
import java.time.Instant

@RestController
@Validated
@RequestMapping("/api/queries")
class QueryController(
    private val rbacService: RbacService,
    private val authAuditLogger: AuthAuditLogger,
    private val authenticatedPrincipalResolver: AuthenticatedPrincipalResolver,
    private val queryExecutionManager: QueryExecutionManager,
    private val queryExecutionProperties: QueryExecutionProperties,
    private val queryValidationService: QueryValidationService,
    private val datasourcePauseService: DatasourcePauseService,
    private val meterRegistry: MeterRegistry,
) {
    @PostMapping
    fun executeQuery(
        @Valid @RequestBody request: QueryExecutionRequest,
        authentication: Authentication,
        httpServletRequest: HttpServletRequest,
    ): ResponseEntity<Any> = submitQuery(request, authentication, httpServletRequest, QuerySubmissionMode.STANDARD)

    @PostMapping("/read-only")
    fun executeReadOnlyQuery(
        @Valid @RequestBody request: QueryExecutionRequest,
        authentication: Authentication,
        httpServletRequest: HttpServletRequest,
    ): ResponseEntity<Any> = submitQuery(request, authentication, httpServletRequest, QuerySubmissionMode.READ_ONLY_STATEMENT)

    @PostMapping("/single-statement")
    fun executeSingleStatement(
        @Valid @RequestBody request: QueryExecutionRequest,
        authentication: Authentication,
        httpServletRequest: HttpServletRequest,
    ): ResponseEntity<Any> = submitQuery(request, authentication, httpServletRequest, QuerySubmissionMode.SINGLE_STATEMENT)

    private fun submitQuery(
        request: QueryExecutionRequest,
        authentication: Authentication,
        httpServletRequest: HttpServletRequest,
        mode: QuerySubmissionMode,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        val datasourceId = request.datasourceId.trim()
        if (datasourcePauseService.isPaused(datasourceId)) {
            return ResponseEntity
                .status(HttpStatus.LOCKED)
                .body(ErrorResponse("Connection '$datasourceId' is paused by an administrator."))
        }
        // Read-only submissions cannot replay executions created through the unrestricted route.
        val idempotencyKey =
            httpServletRequest.getHeader("Idempotency-Key").takeUnless { mode == QuerySubmissionMode.READ_ONLY_STATEMENT }
        return try {
            require(mode == QuerySubmissionMode.STANDARD || !request.credentialProfile.isNullOrBlank()) {
                "An explicit credential profile is required."
            }
            val accessPolicy =
                rbacService.resolveQueryAccessPolicy(
                    principal = principal,
                    datasourceId = datasourceId,
                    requestedCredentialProfile = request.credentialProfile,
                )
            val response =
                queryExecutionManager.submitQuery(
                    actor = principal.username,
                    ipAddress = httpServletRequest.remoteAddr,
                    request = request,
                    policy = accessPolicy,
                    idempotencyKey = idempotencyKey,
                    actorId = principal.userId,
                    mode = mode,
                )
            ResponseEntity.ok(response)
        } catch (ex: QueryAccessDeniedException) {
            auditDeniedExecution(
                actor = principal.username,
                datasourceId = datasourceId,
                ipAddress = httpServletRequest.remoteAddr,
            )
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: DatasourceNotFoundException) {
            ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse(ex.message))
        } catch (ex: QueryIdempotencyConflictException) {
            ResponseEntity.status(HttpStatus.CONFLICT).body(ErrorResponse(ex.message ?: "Idempotency key conflict."))
        } catch (ex: QueryConcurrencyLimitException) {
            ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).body(ErrorResponse(ex.message))
        } catch (ex: QueryAdmissionUnavailableException) {
            ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(ErrorResponse(ex.message))
        } catch (ex: DriverNotAvailableException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: QueryReadOnlyViolationException) {
            auditDeniedExecution(
                actor = principal.username,
                datasourceId = request.datasourceId,
                ipAddress = httpServletRequest.remoteAddr,
            )
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: QueryJustificationRequiredException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(
                ErrorResponse(ex.message ?: "Bad request."),
            )
        }
    }

    @PostMapping("/validate")
    fun validateQuery(
        @Valid @RequestBody request: QueryValidationRequest,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return try {
            val accessPolicy =
                rbacService.resolveQueryAccessPolicy(
                    principal = principal,
                    datasourceId = request.datasourceId,
                    requestedCredentialProfile = request.credentialProfile,
                )
            val response = queryValidationService.validate(request = request, policy = accessPolicy)
            ResponseEntity.ok(response)
        } catch (ex: QueryAccessDeniedException) {
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: DatasourceNotFoundException) {
            ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse(ex.message))
        } catch (ex: DriverNotAvailableException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: ForbiddenNetworkTargetException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(
                ErrorResponse(ex.message ?: "Bad request."),
            )
        }
    }

    @PostMapping("/{executionId}/cancel")
    fun cancelExecution(
        @PathVariable executionId: String,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return handleQueryErrors {
            val response =
                queryExecutionManager.cancelQuery(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    executionId = executionId,
                )
            ResponseEntity.ok(response)
        }
    }

    @GetMapping("/{executionId}")
    fun getExecutionStatus(
        @PathVariable executionId: String,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return handleQueryErrors {
            val response =
                queryExecutionManager.getExecutionStatus(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    executionId = executionId,
                )
            ResponseEntity.ok(response)
        }
    }

    @GetMapping("/{executionId}/results")
    fun getExecutionResults(
        @PathVariable executionId: String,
        @RequestParam(required = false) pageToken: String?,
        @RequestParam(required = false) pageSize: Int?,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return handleQueryErrors {
            val response =
                queryExecutionManager.getQueryResults(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    executionId = executionId,
                    request =
                        QueryResultsRequest(
                            pageToken = pageToken,
                            pageSize = pageSize,
                        ),
                ) { execution ->
                    if (!rbacService.canReadQueryResults(principal, execution.datasourceId, execution.credentialProfile)) {
                        throw QueryAccessDeniedException("Datasource access denied for query results.")
                    }
                }
            ResponseEntity.ok(response)
        }
    }

    @GetMapping("/events", produces = [MediaType.TEXT_EVENT_STREAM_VALUE])
    fun queryStatusEvents(authentication: Authentication): SseEmitter {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return queryExecutionManager.subscribeToStatusEvents(
            actor = principal.username,
            isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
        )
    }

    @GetMapping("/{executionId}/export.csv", produces = ["text/csv"])
    fun exportExecutionResultsCsv(
        @PathVariable executionId: String,
        @RequestParam(name = "headers", required = false, defaultValue = "true") headers: Boolean,
        authentication: Authentication,
        httpServletRequest: HttpServletRequest,
        @RequestParam(name = "spreadsheet", required = false, defaultValue = "false") spreadsheet: Boolean = false,
    ): ResponseEntity<StreamingResponseBody> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return try {
            val status =
                queryExecutionManager.getExecutionStatus(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    executionId = executionId,
                )

            val allowedToExport =
                rbacService.canUserExport(
                    principal = principal,
                    datasourceId = status.datasourceId,
                    credentialProfile = status.credentialProfile,
                )
            if (!allowedToExport) {
                recordExportMetric(outcome = "denied", datasourceId = status.datasourceId)
                authAuditLogger.log(
                    AuthAuditEvent(
                        type = "query.export",
                        actor = principal.username,
                        outcome = "denied",
                        ipAddress = httpServletRequest.remoteAddr,
                        details =
                            mapOf(
                                "executionId" to executionId,
                                "datasourceId" to status.datasourceId,
                                "credentialProfile" to status.credentialProfile,
                            ),
                    ),
                )
                throw QueryCsvExportResponseException(
                    status = HttpStatus.FORBIDDEN,
                    responseMessage = "Datasource export access denied for this query.",
                )
            }

            val exportPayload =
                queryExecutionManager.prepareCsvExport(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    executionId = executionId,
                    includeHeaders = headers,
                    maxExportRows = queryExecutionProperties.maxExportRows,
                )

            val started =
                AuthAuditEvent(
                    type = "query.export",
                    actor = principal.username,
                    outcome = "started",
                    ipAddress = httpServletRequest.remoteAddr,
                    details =
                        mapOf(
                            "executionId" to executionId,
                            "datasourceId" to exportPayload.datasourceId,
                            "credentialProfile" to status.credentialProfile,
                            "rowCount" to exportPayload.rowCount,
                            "headers" to headers,
                            "spreadsheet" to spreadsheet,
                        ),
                )
            authAuditLogger.log(started)

            val responseBody =
                StreamingResponseBody { outputStream ->
                    queryExecutionManager.startCsvExport(executionId)
                    try {
                        QueryCsvWriter.writeCsv(
                            outputStream = outputStream,
                            columns = exportPayload.columns,
                            rows = exportPayload.rows,
                            includeHeaders = exportPayload.includeHeaders,
                            spreadsheet = spreadsheet,
                        )
                        recordExportMetric(outcome = "success", datasourceId = exportPayload.datasourceId)
                        runCatching { authAuditLogger.log(started.copy(outcome = "success")) }
                            .onFailure { logger.warn("Completed CSV export audit failed for executionId={}", executionId, it) }
                    } catch (exception: Exception) {
                        recordExportMetric(outcome = "failure", datasourceId = exportPayload.datasourceId)
                        throw exception
                    } finally {
                        queryExecutionManager.completeCsvExport(executionId)
                    }
                }

            ResponseEntity
                .ok()
                .contentType(MediaType.parseMediaType("text/csv"))
                .header(QueryCsvWriter.MODE_HEADER, QueryCsvWriter.mode(spreadsheet))
                .header("Content-Disposition", "attachment; filename=\"query-$executionId.csv\"")
                .body(responseBody)
        } catch (ex: QueryExecutionNotFoundException) {
            throw QueryCsvExportResponseException(HttpStatus.NOT_FOUND, ex.message)
        } catch (ex: QueryExecutionForbiddenException) {
            throw QueryCsvExportResponseException(HttpStatus.FORBIDDEN, ex.message)
        } catch (ex: QueryResultsNotReadyException) {
            throw QueryCsvExportResponseException(HttpStatus.CONFLICT, ex.message)
        } catch (ex: QueryResultsExpiredException) {
            throw QueryCsvExportResponseException(HttpStatus.GONE, ex.message)
        } catch (ex: QueryInvalidPageTokenException) {
            throw QueryCsvExportResponseException(HttpStatus.BAD_REQUEST, ex.message)
        } catch (ex: QueryExportLimitExceededException) {
            throw QueryCsvExportResponseException(HttpStatus.BAD_REQUEST, ex.message)
        } catch (ex: QueryAccessDeniedException) {
            throw QueryCsvExportResponseException(HttpStatus.FORBIDDEN, ex.message)
        } catch (ex: QueryReadOnlyViolationException) {
            throw QueryCsvExportResponseException(HttpStatus.FORBIDDEN, ex.message)
        } catch (ex: IllegalArgumentException) {
            throw QueryCsvExportResponseException(HttpStatus.BAD_REQUEST, ex.message ?: "Bad request.")
        }
    }

    @ExceptionHandler(QueryCsvExportResponseException::class)
    private fun handleCsvExportResponseException(exception: QueryCsvExportResponseException): ResponseEntity<ByteArray> =
        csvErrorResponse(exception.status, exception.responseMessage)

    @GetMapping("/history")
    fun queryHistory(
        @RequestParam(required = false) datasourceId: String?,
        @RequestParam(required = false) status: String?,
        @RequestParam(required = false) from: String?,
        @RequestParam(required = false) to: String?,
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) offset: Int?,
        @RequestParam(required = false) actor: String?,
        @RequestParam(required = false) sort: String?,
        @RequestParam(defaultValue = "false") includeTotal: Boolean,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return try {
            val fromInstant = parseInstantParam("from", from)
            val toInstant = parseInstantParam("to", to)
            if (fromInstant != null && toInstant != null && fromInstant.isAfter(toInstant)) {
                throw IllegalArgumentException("from must be less than or equal to to.")
            }

            val statusFilter =
                status?.trim()?.takeIf { it.isNotBlank() }?.let { value ->
                    QueryExecutionStatus.valueOf(value.uppercase())
                }
            val sortOrder = parseHistorySort(sort)

            val history =
                queryExecutionManager.listHistory(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    datasourceId = datasourceId,
                    status = statusFilter,
                    from = fromInstant,
                    to = toInstant,
                    limit = limit ?: 100,
                    actorFilter = actor,
                    offset = offset ?: 0,
                    sortOrder = sortOrder,
                )
            val builder = ResponseEntity.ok()
            if (includeTotal) {
                val total =
                    queryExecutionManager.countHistory(
                        principal.username,
                        principal.roles.contains("SYSTEM_ADMIN"),
                        datasourceId,
                        statusFilter,
                        fromInstant,
                        toInstant,
                        actor,
                    )
                builder.header("X-Total-Count", total.toString())
            }
            builder.body(history)
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message ?: "Bad request."))
        }
    }

    @GetMapping("/history/actors")
    fun listHistoryActors(): List<String> = queryExecutionManager.listHistoryActors()

    @PostMapping("/history/search")
    fun searchHistory(
        @RequestBody request: QueryHistorySearchRequest,
        authentication: Authentication,
    ): ResponseEntity<Any> {
        val principal = authenticatedPrincipalResolver.resolve(authentication)
        return try {
            val from = parseInstantParam("from", request.from)
            val to = parseInstantParam("to", request.to)
            require(from == null || to == null || !from.isAfter(to)) { "from must be less than or equal to to." }
            require(request.pageSize in 1..1000) { "pageSize must be between 1 and 1000." }
            require((request.search?.length ?: 0) <= 160) { "Search can contain up to 160 characters." }
            val position =
                request.cursor?.let {
                    val submittedAt = parseInstantParam("cursor.submittedAt", it.submittedAt)
                    require(submittedAt != null && it.executionId.isNotBlank() && it.executionId.length <= 36) {
                        "Invalid history cursor."
                    }
                    QueryHistoryPosition(submittedAt, it.executionId)
                }
            val filter =
                QueryHistoryFilter(
                    actor = principal.username,
                    isSystemAdmin = principal.roles.contains("SYSTEM_ADMIN"),
                    datasourceId = request.datasourceId,
                    status =
                        request.status
                            ?.trim()
                            ?.takeIf { it.isNotBlank() }
                            ?.let { QueryExecutionStatus.valueOf(it.uppercase()) },
                    from = from,
                    to = to,
                    limit = request.pageSize,
                    offset = 0,
                    actorFilter = request.actor,
                    sortOrder = parseHistorySort(request.sort),
                    search = request.search,
                    after = position,
                )
            ResponseEntity.ok(queryExecutionManager.searchHistory(filter))
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.badRequest().body(ErrorResponse(ex.message ?: "Bad request."))
        }
    }

    private fun parseHistorySort(sort: String?): QueryHistorySortOrder =
        when (sort?.trim()?.lowercase()) {
            null, "", "newest", "desc", "descending" -> QueryHistorySortOrder.NEWEST
            "oldest", "asc", "ascending" -> QueryHistorySortOrder.OLDEST
            else -> throw IllegalArgumentException("sort must be newest or oldest.")
        }

    private fun handleQueryErrors(action: () -> ResponseEntity<Any>): ResponseEntity<Any> =
        try {
            action()
        } catch (ex: QueryExecutionNotFoundException) {
            ResponseEntity.status(HttpStatus.NOT_FOUND).body(ErrorResponse(ex.message))
        } catch (ex: QueryExecutionForbiddenException) {
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: QueryResultsNotReadyException) {
            ResponseEntity.status(HttpStatus.CONFLICT).body(ErrorResponse(ex.message))
        } catch (ex: QueryResultsExpiredException) {
            ResponseEntity.status(HttpStatus.GONE).body(ErrorResponse(ex.message))
        } catch (ex: QueryInvalidPageTokenException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: QueryExportLimitExceededException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(ErrorResponse(ex.message))
        } catch (ex: QueryAccessDeniedException) {
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: QueryReadOnlyViolationException) {
            ResponseEntity.status(HttpStatus.FORBIDDEN).body(ErrorResponse(ex.message))
        } catch (ex: IllegalArgumentException) {
            ResponseEntity.status(HttpStatus.BAD_REQUEST).body(
                ErrorResponse(ex.message ?: "Bad request."),
            )
        }

    private fun auditDeniedExecution(
        actor: String,
        datasourceId: String,
        ipAddress: String?,
    ) {
        authAuditLogger.log(
            AuthAuditEvent(
                type = "query.execute",
                actor = actor,
                outcome = "denied",
                ipAddress = ipAddress,
                details = mapOf("datasourceId" to datasourceId),
            ),
        )
    }

    private val logger = LoggerFactory.getLogger(QueryController::class.java)

    private fun recordExportMetric(
        outcome: String,
        datasourceId: String,
    ) {
        meterRegistry
            .counter(
                "dwarvenpick.query.export.attempts",
                "outcome",
                outcome,
                "datasourceId",
                datasourceId,
            ).increment()
    }

    private fun parseInstantParam(
        name: String,
        value: String?,
    ): Instant? {
        val trimmed = value?.trim()?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { Instant.parse(trimmed) }
            .getOrElse {
                throw IllegalArgumentException("$name must be an ISO-8601 timestamp.")
            }
    }

    private fun toCsvError(message: String?): ByteArray {
        val safeMessage = message ?: "Bad request."
        val escaped = safeMessage.replace("\"", "\"\"")
        return "error\n\"$escaped\"\n".toByteArray(Charsets.UTF_8)
    }

    private fun csvErrorResponse(
        status: HttpStatus,
        message: String?,
    ): ResponseEntity<ByteArray> =
        ResponseEntity
            .status(status)
            .contentType(MediaType.parseMediaType("text/csv"))
            .body(toCsvError(message))
}

private class QueryCsvExportResponseException(
    val status: HttpStatus,
    val responseMessage: String?,
) : RuntimeException(responseMessage)
