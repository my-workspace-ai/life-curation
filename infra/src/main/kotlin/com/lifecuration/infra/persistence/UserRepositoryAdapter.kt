package com.lifecuration.infra.persistence

import com.lifecuration.business.model.User
import com.lifecuration.business.port.UserRepositoryPort
import org.springframework.stereotype.Component

@Component
class UserRepositoryAdapter(
    private val userJdbcRepository: UserJdbcRepository,
) : UserRepositoryPort {

    override fun findByKakaoId(kakaoId: String): User? =
        userJdbcRepository.findByKakaoId(kakaoId).orElse(null)?.toDomain()

    override fun save(user: User): User {
        val entity = user.toEntity()
        return if (userJdbcRepository.existsById(entity.id)) {
            userJdbcRepository.update(entity).toDomain()
        } else {
            userJdbcRepository.insert(entity).toDomain()
        }
    }
}

private fun UserEntity.toDomain() = User(
    id = id,
    kakaoId = kakaoId,
    email = email,
    nickname = nickname,
    profileImage = profileImage,
)

private fun User.toEntity() = UserEntity(
    id = id,
    kakaoId = kakaoId,
    email = email,
    nickname = nickname,
    profileImage = profileImage,
)
