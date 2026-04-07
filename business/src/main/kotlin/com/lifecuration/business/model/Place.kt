package com.lifecuration.business.model

import com.github.f4b6a3.uuid.UuidCreator
import java.util.UUID

data class Place(
    val id: UUID = UuidCreator.getTimeOrderedEpochPlus1(),
    val userId: UUID? = null,
    val placeName: String?,
    val address: String?,
    val category: String?,
    val recommendedMenu: List<String>?,
    val mood: String?,
    val thumbnailUrl: String?,
)
