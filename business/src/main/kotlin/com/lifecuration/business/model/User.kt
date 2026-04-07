package com.lifecuration.business.model

import com.github.f4b6a3.uuid.UuidCreator
import java.util.UUID

data class User(
    val id: UUID = UuidCreator.getTimeOrderedEpochPlus1(),
    val kakaoId: String,
    val email: String?,
    val nickname: String?,
    val profileImage: String?,
)
