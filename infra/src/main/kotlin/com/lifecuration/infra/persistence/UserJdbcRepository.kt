package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional
import java.util.UUID

@Repository
interface UserJdbcRepository : JdbcRepository<UserEntity, UUID> {
    fun findByKakaoId(kakaoId: String): Optional<UserEntity>
}
