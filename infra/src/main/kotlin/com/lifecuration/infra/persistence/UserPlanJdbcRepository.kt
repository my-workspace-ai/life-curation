package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional
import java.util.UUID

@Repository
interface UserPlanJdbcRepository : JdbcRepository<UserPlanEntity, UUID> {
    fun findByUserId(userId: UUID): Optional<UserPlanEntity>
}
