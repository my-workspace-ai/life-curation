plugins {
    kotlin("jvm")
}

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

dependencies {
    implementation("org.jetbrains.kotlin:kotlin-reflect")
    implementation("io.github.oshai:kotlin-logging-jvm:6.0.9")

    // UUID v7 생성 — ID 전략은 비즈니스 관심사
    api("com.github.f4b6a3:uuid-creator:6.0.0")
}
