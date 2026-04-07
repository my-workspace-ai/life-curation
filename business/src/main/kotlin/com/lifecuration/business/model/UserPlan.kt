package com.lifecuration.business.model

import java.time.LocalDateTime
import java.util.UUID

data class UserPlan(
    val id: UUID? = null,
    val userId: UUID,
    val plan: String,  // free | premium | admin
    val startedAt: LocalDateTime? = null,
    val expiresAt: LocalDateTime? = null,
)
