package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional

@Repository
interface UserPlanJdbcRepository : JdbcRepository<UserPlanEntity, Long> {
    fun findByUserId(userId: Long): Optional<UserPlanEntity>
}
