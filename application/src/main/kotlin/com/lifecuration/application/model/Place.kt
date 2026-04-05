package com.lifecuration.application.model

data class Place(
    val id: Long? = null,
    val userId: Long? = null,
    val placeName: String?,
    val address: String?,
    val category: String?,
    val recommendedMenu: List<String>?,
    val mood: String?,
    val thumbnailUrl: String?,
)
