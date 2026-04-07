package com.lifecuration.application.config

import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.ApplicationArguments
import org.springframework.boot.ApplicationRunner
import org.springframework.stereotype.Component

private val logger = KotlinLogging.logger {}

@Component
class EnvValidationConfig(
    @Value("\${app.dev-mode:false}") private val devMode: Boolean,
) : ApplicationRunner {

    private val required = listOf("ANTHROPIC_API_KEY", "KAKAO_CLIENT_ID", "KAKAO_CLIENT_SECRET")

    override fun run(args: ApplicationArguments) {
        if (devMode) {
            logger.warn { "⚠️  DEV MODE 활성화 — 환경변수 검증 및 외부 API 호출을 건너뜁니다." }
            return
        }
        val missing = required.filter { System.getenv(it).isNullOrBlank() }
        if (missing.isNotEmpty()) {
            val message = """
                |
                |========================================================
                |  필수 환경변수가 설정되지 않았습니다:
                |    ${missing.joinToString(", ")}
                |
                |  설정 방법:
                |    export ANTHROPIC_API_KEY=sk-ant-...
                |
                |  또는 .env.example을 참고하여 환경변수를 설정하세요.
                |========================================================
            """.trimMargin()
            logger.error { message }
            throw IllegalStateException("필수 환경변수 누락: ${missing.joinToString(", ")}")
        }
        logger.info { "환경변수 검증 완료" }
    }
}
