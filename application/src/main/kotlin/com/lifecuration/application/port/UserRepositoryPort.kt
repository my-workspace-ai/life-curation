package com.lifecuration.application.port

import com.lifecuration.application.model.User

interface UserRepositoryPort {
    fun findByKakaoId(kakaoId: String): User?
    fun save(user: User): User
}
