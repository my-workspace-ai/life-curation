plugins {
    kotlin("jvm")
    kotlin("plugin.spring")
    id("io.spring.dependency-management")
}

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

dependencyManagement {
    imports {
        mavenBom("org.springframework.boot:spring-boot-dependencies:3.3.4")
    }
}

dependencies {
    implementation(project(":business"))

    // Spring Data JDBC (JPA 미사용)
    implementation("org.springframework.boot:spring-boot-starter-data-jdbc")

    // Naver spring-jdbc-plus — Spring Boot 3.x 호환 버전 4.x
    // https://github.com/naver/spring-jdbc-plus
    implementation("com.navercorp.spring:spring-boot-starter-data-jdbc-plus-repository:3.3.4")
    implementation("com.navercorp.spring:spring-boot-starter-data-jdbc-plus-sql:3.3.4")

    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("org.jetbrains.kotlin:kotlin-reflect")
    implementation("io.github.oshai:kotlin-logging-jvm:6.0.9")

    runtimeOnly("com.h2database:h2")

    // UUID v7 생성
    implementation("com.github.f4b6a3:uuid-creator:6.0.0")
}
