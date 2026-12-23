plugins {
    kotlin("jvm")
    kotlin("plugin.spring")
    id("org.springframework.boot")
    id("io.spring.dependency-management")
}

extra["testcontainers.version"] = "1.21.0"
extra["httpclient5.version"] = "5.6.4"
extra["httpcore5.version"] = "5.4.3"

fun releaseMetadataValue(name: String): String = System.getenv(name)?.trim()?.takeIf { it.isNotBlank() } ?: "unknown"

dependencies {
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    implementation("org.springframework.boot:spring-boot-starter-jdbc")
    implementation("org.springframework.boot:spring-boot-starter-oauth2-client")
    implementation("org.springframework.boot:spring-boot-starter-security")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    implementation("org.springframework.boot:spring-boot-jackson2")
    implementation("org.springframework.boot:spring-boot-starter-session-jdbc")
    implementation("com.google.guava:guava:33.7.2-jre")
    implementation("io.micrometer:micrometer-registry-prometheus")
    implementation("com.zaxxer:HikariCP")
    implementation("com.fasterxml.jackson.dataformat:jackson-dataformat-yaml")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("org.springframework.boot:spring-boot-starter-flyway")
    implementation("org.jetbrains.kotlin:kotlin-reflect")
    implementation("org.springframework.ldap:spring-ldap-core")
    implementation("com.aerospike:aerospike-client-jdk8:9.0.5")

    runtimeOnly("org.postgresql:postgresql:42.7.12")
    runtimeOnly("org.flywaydb:flyway-database-postgresql")
    runtimeOnly("com.mysql:mysql-connector-j")
    runtimeOnly("org.mariadb.jdbc:mariadb-java-client")
    runtimeOnly("io.trino:trino-jdbc:479")
    runtimeOnly("com.aerospike:aerospike-jdbc:1.10.1")
    runtimeOnly("com.h2database:h2")

    testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
    testImplementation("org.springframework.boot:spring-boot-starter-security-test")
    testImplementation(enforcedPlatform("org.testcontainers:testcontainers-bom:1.21.0"))
    testImplementation("org.testcontainers:junit-jupiter")
    testImplementation("org.testcontainers:ldap")
    testImplementation("org.testcontainers:mysql")
    testImplementation("org.testcontainers:postgresql")
}

springBoot {
    buildInfo {
        properties {
            additional =
                mapOf(
                    "source.sha" to releaseMetadataValue("DWARVENPICK_SOURCE_SHA"),
                    "source.ref" to releaseMetadataValue("DWARVENPICK_SOURCE_REF"),
                    "image.tag" to releaseMetadataValue("DWARVENPICK_IMAGE_TAG"),
                    "build.tag" to releaseMetadataValue("DWARVENPICK_BUILD_TAG"),
                )
        }
    }
}

kotlin {
    compilerOptions {
        freeCompilerArgs.addAll("-Xjsr305=strict")
    }
}

tasks.withType<Test>().configureEach {
    // The Docker client bundled with Testcontainers 1.x defaults below the API floor of newer daemons.
    systemProperty("api.version", providers.systemProperty("api.version").orElse("1.44").get())
}
