package com.lifecuration.application.adapter.web

import com.lifecuration.business.port.PlaceRepositoryPort
import com.lifecuration.business.port.UserPlanRepositoryPort
import org.springframework.http.ResponseEntity
import org.springframework.security.core.annotation.AuthenticationPrincipal
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.time.LocalDateTime
import java.util.UUID

@RestController
@RequestMapping("/api/users")
class UserController(
    private val userPlanRepositoryPort: UserPlanRepositoryPort,
    private val placeRepositoryPort: PlaceRepositoryPort,
) {
    @GetMapping("/me/plan")
    fun getMyPlan(@AuthenticationPrincipal userId: UUID): ResponseEntity<PlanResponse> {
        val plan = userPlanRepositoryPort.findByUserId(userId)?.plan ?: "free"
        val savedCount = placeRepositoryPort.countByUserId(userId)
        return ResponseEntity.ok(
            PlanResponse(
                plan = plan,
                savedCount = savedCount,
                limit = if (plan == "free") 30 else null,
                expiresAt = userPlanRepositoryPort.findByUserId(userId)?.expiresAt,
            )
        )
    }
}

data class PlanResponse(
    val plan: String,
    val savedCount: Int,
    val limit: Int?,
    val expiresAt: LocalDateTime?,
)
