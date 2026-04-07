package com.lifecuration.infra.persistence

import com.github.f4b6a3.uuid.UuidCreator
import com.lifecuration.business.model.User
import com.lifecuration.business.port.UserRepositoryPort
import org.springframework.stereotype.Component
import java.util.UUID

@Component
class UserRepositoryAdapter(
    private val userJdbcRepository: UserJdbcRepository,
) : UserRepositoryPort {

    override fun findByKakaoId(kakaoId: String): User? =
        userJdbcRepository.findByKakaoId(kakaoId).orElse(null)?.toDomain()

    override fun save(user: User): User {
        val entity = user.toEntity()
        return if (user.id == null) {
            userJdbcRepository.insert(entity).toDomain()
        } else {
            userJdbcRepository.update(entity).toDomain()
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
    id = id ?: UuidCreator.getTimeOrderedEpochPlus1(),
    kakaoId = kakaoId,
    email = email,
    nickname = nickname,
    profileImage = profileImage,
)
