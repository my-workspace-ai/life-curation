package com.lifecuration.infra.persistence

import com.lifecuration.business.model.Plan
import com.lifecuration.business.model.UserPlan
import com.lifecuration.business.port.UserPlanRepositoryPort
import org.springframework.stereotype.Component
import java.time.LocalDateTime
import java.util.UUID

@Component
class UserPlanRepositoryAdapter(
    private val userPlanJdbcRepository: UserPlanJdbcRepository,
) : UserPlanRepositoryPort {

    override fun save(userPlan: UserPlan): UserPlan {
        val entity = userPlan.toEntity()
        return if (userPlanJdbcRepository.existsById(entity.id)) {
            userPlanJdbcRepository.update(entity).toDomain()
        } else {
            userPlanJdbcRepository.insert(entity).toDomain()
        }
    }

    override fun findByUserId(userId: UUID): UserPlan? =
        userPlanJdbcRepository.findByUserId(userId).orElse(null)?.toDomain()

    override fun update(userPlan: UserPlan): UserPlan =
        userPlanJdbcRepository.update(userPlan.toEntity().copy(updatedAt = LocalDateTime.now())).toDomain()
}

private fun UserPlanEntity.toDomain() = UserPlan(
    id = id,
    userId = userId,
    plan = Plan.from(plan),
    startedAt = startedAt,
    expiresAt = expiresAt,
)

private fun UserPlan.toEntity() = UserPlanEntity(
    id = id,
    userId = userId,
    plan = plan.name.lowercase(),
    startedAt = startedAt,
    expiresAt = expiresAt,
)
