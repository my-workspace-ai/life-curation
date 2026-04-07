package com.lifecuration.business.port

import com.lifecuration.business.model.UserPlan

interface UserPlanRepositoryPort {
    fun save(userPlan: UserPlan): UserPlan
    fun findByUserId(userId: Long): UserPlan?
    fun update(userPlan: UserPlan): UserPlan
}
