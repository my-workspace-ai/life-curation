package com.lifecuration.business.model

import com.github.f4b6a3.uuid.UuidCreator
import java.time.LocalDateTime
import java.util.UUID

data class UserPlan(
    val id: UUID = UuidCreator.getTimeOrderedEpochPlus1(),
    val userId: UUID,
    val plan: Plan,
    val startedAt: LocalDateTime? = null,
    val expiresAt: LocalDateTime? = null,
)
