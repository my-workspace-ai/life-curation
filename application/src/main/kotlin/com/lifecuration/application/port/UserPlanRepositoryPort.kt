package com.lifecuration.application.port

import com.lifecuration.application.model.UserPlan

interface UserPlanRepositoryPort {
    fun save(userPlan: UserPlan): UserPlan
    fun findByUserId(userId: Long): UserPlan?
    fun update(userPlan: UserPlan): UserPlan
}
