package com.lifecuration.api.domain.place

import com.fasterxml.jackson.annotation.JsonProperty

data class AnalyzeRequest(
    val youtubeUrl: String,
)

data class ParsedPlaceDto(
    @JsonProperty("place_name") val placeName: String?,
    @JsonProperty("address") val address: String?,
    @JsonProperty("category") val category: String?,
    @JsonProperty("recommended_menu") val recommendedMenu: List<String>?,
    @JsonProperty("mood") val mood: String?,
    @JsonProperty("thumbnail_url") val thumbnailUrl: String?,
)
