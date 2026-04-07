package com.lifecuration.business.model

import java.util.UUID

data class User(
    val id: UUID?,
    val kakaoId: String,
    val email: String?,
    val nickname: String?,
    val profileImage: String?,
)
