package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional
import java.util.UUID

@Repository
interface PlaceJdbcRepository : JdbcRepository<PlaceEntity, UUID> {
    fun countByUserId(userId: UUID): Int
    fun findAllByUserId(userId: UUID): List<PlaceEntity>
    fun findByIdAndUserId(id: UUID, userId: UUID): Optional<PlaceEntity>
}
