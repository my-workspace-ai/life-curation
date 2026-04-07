package com.lifecuration.business.port

import com.lifecuration.business.model.User

interface UserRepositoryPort {
    fun findByKakaoId(kakaoId: String): User?
    fun save(user: User): User
}
