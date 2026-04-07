package com.lifecuration.business.model

import com.lifecuration.business.support.UuidGenerator
import java.time.LocalDateTime
import java.util.UUID

data class UserPlan(
    val id: UUID = UuidGenerator.generate(),
    val userId: UUID,
    val plan: Plan,
    val startedAt: LocalDateTime? = null,
    val expiresAt: LocalDateTime? = null,
)
