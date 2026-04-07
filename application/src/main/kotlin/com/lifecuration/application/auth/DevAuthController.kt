package com.lifecuration.application.auth

import com.lifecuration.business.model.Plan
import com.lifecuration.business.model.User
import com.lifecuration.business.model.UserPlan
import com.lifecuration.business.port.UserPlanRepositoryPort
import com.lifecuration.business.port.UserRepositoryPort
import io.github.oshai.kotlinlogging.KotlinLogging
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

private val logger = KotlinLogging.logger {}

@RestController
@RequestMapping("/api/auth")
@ConditionalOnProperty(name = ["app.dev-mode"], havingValue = "true")
class DevAuthController(
    private val userRepositoryPort: UserRepositoryPort,
    private val userPlanRepositoryPort: UserPlanRepositoryPort,
    private val jwtService: JwtService,
) {

    @PostMapping("/dev-login")
    fun devLogin(): ResponseEntity<Map<String, String>> {
        logger.warn { "[DEV] dev-login 호출 — 개발용 전용, 프로덕션에서 절대 사용 금지" }

        val user = userRepositoryPort.findByKakaoId("__dev__")
            ?: userRepositoryPort.save(
                User(kakaoId = "__dev__", email = null, nickname = "개발자", profileImage = null),
            )

        if (userPlanRepositoryPort.findByUserId(user.id) == null) {
            userPlanRepositoryPort.save(UserPlan(userId = user.id, plan = Plan.ADMIN))
        }

        val token = jwtService.generate(user.id)
        return ResponseEntity.ok(mapOf("token" to token))
    }
}
