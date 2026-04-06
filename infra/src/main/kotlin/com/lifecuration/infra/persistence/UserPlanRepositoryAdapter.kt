package com.lifecuration.infra.persistence

import com.lifecuration.application.model.UserPlan
import com.lifecuration.application.port.UserPlanRepositoryPort
import org.springframework.stereotype.Component
import java.time.LocalDateTime

@Component
class UserPlanRepositoryAdapter(
    private val userPlanJdbcRepository: UserPlanJdbcRepository,
) : UserPlanRepositoryPort {

    override fun save(userPlan: UserPlan): UserPlan =
        userPlanJdbcRepository.save(userPlan.toEntity()).toDomain()

    override fun findByUserId(userId: Long): UserPlan? =
        userPlanJdbcRepository.findByUserId(userId).orElse(null)?.toDomain()

    override fun update(userPlan: UserPlan): UserPlan =
        userPlanJdbcRepository.save(userPlan.toEntity().copy(updatedAt = LocalDateTime.now())).toDomain()
}

private fun UserPlanEntity.toDomain() = UserPlan(
    id = id,
    userId = userId,
    plan = plan,
    startedAt = startedAt,
    expiresAt = expiresAt,
)

private fun UserPlan.toEntity() = UserPlanEntity(
    id = id,
    userId = userId,
    plan = plan,
    startedAt = startedAt,
    expiresAt = expiresAt,
)
