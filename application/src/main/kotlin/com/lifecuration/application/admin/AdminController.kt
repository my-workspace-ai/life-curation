package com.lifecuration.application.admin

import com.lifecuration.business.model.Plan
import org.springframework.format.annotation.DateTimeFormat
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.LocalDateTime
import java.util.UUID

@RestController
@RequestMapping("/api/admin")
class AdminController(
    private val adminService: AdminService,
) {
    @GetMapping("/users")
    fun getUsers(
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "20") size: Int,
        @RequestParam(required = false) plan: Plan?,
        @RequestParam(required = false) q: String?,
    ): ResponseEntity<AdminUsersResponse> =
        ResponseEntity.ok(adminService.getUsers(page, size, plan, q))

    @PatchMapping("/users/{userId}/plan")
    fun updatePlan(
        @PathVariable userId: UUID,
        @RequestBody request: UpdatePlanRequest,
    ): ResponseEntity<Unit> {
        adminService.updateUserPlan(userId, request.plan, request.expiresAt)
        return ResponseEntity.noContent().build()
    }
}

data class UpdatePlanRequest(
    val plan: Plan,
    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME)
    val expiresAt: LocalDateTime? = null,
)
