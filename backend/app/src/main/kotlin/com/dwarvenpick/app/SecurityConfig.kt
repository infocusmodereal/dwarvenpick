package com.dwarvenpick.app

import com.dwarvenpick.app.auth.AuthProperties
import com.dwarvenpick.app.auth.OidcAuthenticationFailureHandler
import com.dwarvenpick.app.auth.OidcAuthenticationSuccessHandler
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletResponse
import org.springframework.beans.factory.ObjectProvider
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.http.MediaType
import org.springframework.security.config.Customizer
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.security.web.SecurityFilterChain
import org.springframework.security.web.context.HttpSessionSecurityContextRepository
import org.springframework.security.web.context.SecurityContextRepository
import org.springframework.security.web.csrf.CookieCsrfTokenRepository
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter

@Configuration
class SecurityConfig(
    private val objectMapper: ObjectMapper,
    private val authProperties: AuthProperties,
    private val oidcSuccessHandlerProvider: ObjectProvider<OidcAuthenticationSuccessHandler>,
    private val oidcFailureHandlerProvider: ObjectProvider<OidcAuthenticationFailureHandler>,
    @Value("\${management.endpoint.prometheus.enabled:true}")
    private val prometheusEndpointEnabled: Boolean,
) {
    @Bean
    fun passwordEncoder(): PasswordEncoder = BCryptPasswordEncoder()

    @Bean
    fun securityContextRepository(): SecurityContextRepository = HttpSessionSecurityContextRepository()

    @Bean
    fun securityFilterChain(
        http: HttpSecurity,
        securityContextRepository: SecurityContextRepository,
    ): SecurityFilterChain {
        val publicMatchers =
            mutableListOf(
                "/actuator/health",
                "/actuator/health/**",
                "/actuator/info",
                "/api/health",
                "/api/version",
                "/api/auth/login",
                "/api/auth/ldap/login",
                "/api/auth/csrf",
                "/api/auth/methods",
            )
        if (authProperties.isOidcAuthEnabled()) {
            publicMatchers.add("/oauth2/**")
            publicMatchers.add("/login/oauth2/**")
        }
        if (prometheusEndpointEnabled) {
            publicMatchers.add("/actuator/prometheus")
        }

        http
            .csrf {
                it.csrfTokenRepository(CookieCsrfTokenRepository.withHttpOnlyFalse())
            }.securityContext { context ->
                context.securityContextRepository(securityContextRepository)
            }.authorizeHttpRequests {
                it
                    .requestMatchers(*publicMatchers.toTypedArray())
                    .permitAll()
                    .requestMatchers(
                        "/api/admin/**",
                        "/api/auth/admin/**",
                        "/api/queries/history/actors",
                    ).hasRole("SYSTEM_ADMIN")
                    .requestMatchers(
                        "/api/datasources/*/test-connection",
                    ).hasRole("SYSTEM_ADMIN")
                    .anyRequest()
                    .authenticated()
            }.headers { headers ->
                headers.contentTypeOptions(Customizer.withDefaults())
                headers.referrerPolicy { referrerPolicy ->
                    referrerPolicy.policy(
                        ReferrerPolicyHeaderWriter.ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
                    )
                }
            }.exceptionHandling {
                it.authenticationEntryPoint { _, response, _ ->
                    writeJsonError(
                        response = response,
                        status = HttpServletResponse.SC_UNAUTHORIZED,
                        message = "Authentication required.",
                    )
                }
                it.accessDeniedHandler { _, response, _ ->
                    writeJsonError(
                        response = response,
                        status = HttpServletResponse.SC_FORBIDDEN,
                        message = "Access denied or CSRF token is invalid.",
                    )
                }
            }.httpBasic { basic -> basic.disable() }
            .formLogin { form -> form.disable() }
            .logout { logout -> logout.disable() }

        if (authProperties.isOidcAuthEnabled()) {
            http.oauth2Login { oauth ->
                oauth.successHandler(oidcSuccessHandlerProvider.getObject())
                oauth.failureHandler(oidcFailureHandlerProvider.getObject())
            }
        }

        return http.build()
    }

    private fun writeJsonError(
        response: HttpServletResponse,
        status: Int,
        message: String,
    ) {
        SecurityContextHolder.clearContext()
        response.status = status
        response.contentType = MediaType.APPLICATION_JSON_VALUE
        response.characterEncoding = Charsets.UTF_8.name()
        response.writer.write(objectMapper.writeValueAsString(mapOf("error" to message)))
    }
}
