package com.lifecuration.infra.persistence

import com.github.f4b6a3.uuid.UuidCreator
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
        return if (userPlan.id == null) {
            userPlanJdbcRepository.insert(entity).toDomain()
        } else {
            userPlanJdbcRepository.update(entity).toDomain()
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
    plan = plan,
    startedAt = startedAt,
    expiresAt = expiresAt,
)

private fun UserPlan.toEntity() = UserPlanEntity(
    id = id ?: UuidCreator.getTimeOrderedEpochPlus1(),
    userId = userId,
    plan = plan,
    startedAt = startedAt,
    expiresAt = expiresAt,
)
