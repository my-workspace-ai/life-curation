package com.lifecuration.business.port

import com.lifecuration.business.model.UserPlan
import java.util.UUID

interface UserPlanRepositoryPort {
    fun save(userPlan: UserPlan): UserPlan
    fun findByUserId(userId: UUID): UserPlan?
    fun update(userPlan: UserPlan): UserPlan
}
