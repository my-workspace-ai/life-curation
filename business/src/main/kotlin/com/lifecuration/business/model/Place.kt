package com.lifecuration.business.model

import java.util.UUID

data class Place(
    val id: UUID? = null,
    val userId: UUID? = null,
    val placeName: String?,
    val address: String?,
    val category: String?,
    val recommendedMenu: List<String>?,
    val mood: String?,
    val thumbnailUrl: String?,
)
