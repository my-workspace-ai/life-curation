package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional

@Repository
interface PlaceJdbcRepository : JdbcRepository<PlaceEntity, Long> {
    fun countByUserId(userId: Long): Int
    fun findAllByUserId(userId: Long): List<PlaceEntity>
    fun findByIdAndUserId(id: Long, userId: Long): Optional<PlaceEntity>
}
