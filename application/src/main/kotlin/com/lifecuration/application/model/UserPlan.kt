package com.lifecuration.application.model

import java.time.LocalDateTime

data class UserPlan(
    val id: Long? = null,
    val userId: Long,
    val plan: String,  // free | premium | admin
    val startedAt: LocalDateTime? = null,
    val expiresAt: LocalDateTime? = null,
)
