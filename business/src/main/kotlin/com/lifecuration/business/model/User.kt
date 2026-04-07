package com.lifecuration.business.model

data class User(
    val id: Long,
    val kakaoId: String,
    val email: String?,
    val nickname: String?,
    val profileImage: String?,
)
