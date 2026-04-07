package com.lifecuration.business.model

import com.lifecuration.business.support.UuidGenerator
import java.util.UUID

data class User(
    val id: UUID = UuidGenerator.generate(),
    val kakaoId: String,
    val email: String?,
    val nickname: String?,
    val profileImage: String?,
)
