package com.lifecuration.infra.persistence

import com.lifecuration.application.model.User
import com.lifecuration.application.port.UserRepositoryPort
import org.springframework.stereotype.Component

@Component
class UserRepositoryAdapter(
    private val userJdbcRepository: UserJdbcRepository,
) : UserRepositoryPort {

    override fun findByKakaoId(kakaoId: String): User? =
        userJdbcRepository.findByKakaoId(kakaoId).orElse(null)?.toDomain()

    override fun save(user: User): User =
        userJdbcRepository.save(user.toEntity()).toDomain()
}

private fun UserEntity.toDomain() = User(
    id = id!!,
    kakaoId = kakaoId,
    email = email,
    nickname = nickname,
    profileImage = profileImage,
)

private fun User.toEntity() = UserEntity(
    id = null,
    kakaoId = kakaoId,
    email = email,
    nickname = nickname,
    profileImage = profileImage,
)
