package com.lifecuration.infra.persistence

import org.springframework.data.annotation.Id
import org.springframework.data.relational.core.mapping.Column
import org.springframework.data.relational.core.mapping.Table
import java.time.LocalDateTime

@Table("user_plan")
data class UserPlanEntity(
    @Id @Column("id") val id: Long? = null,
    @Column("user_id") val userId: Long,
    @Column("plan") val plan: String,
    @Column("started_at") val startedAt: LocalDateTime? = null,
    @Column("expires_at") val expiresAt: LocalDateTime? = null,
    @Column("created_at") val createdAt: LocalDateTime? = null,
    @Column("updated_at") val updatedAt: LocalDateTime? = null,
)
