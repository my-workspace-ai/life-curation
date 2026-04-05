package com.lifecuration.infra.persistence

import com.navercorp.spring.data.jdbc.plus.repository.JdbcRepository
import org.springframework.stereotype.Repository
import java.util.Optional

@Repository
interface UserJdbcRepository : JdbcRepository<UserEntity, Long> {
    fun findByKakaoId(kakaoId: String): Optional<UserEntity>
}
