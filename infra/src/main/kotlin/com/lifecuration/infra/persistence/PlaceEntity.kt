package com.lifecuration.infra.persistence

import com.lifecuration.application.model.Place
import org.springframework.data.annotation.Id
import org.springframework.data.relational.core.mapping.Column
import org.springframework.data.relational.core.mapping.Table
import java.time.LocalDateTime

@Table("place")
data class PlaceEntity(
    @Id @Column("id") val id: Long? = null,
    @Column("user_id") val userId: Long?,
    @Column("place_name") val placeName: String?,
    @Column("address") val address: String?,
    @Column("category") val category: String?,
    @Column("recommended_menu") val recommendedMenu: String?,
    @Column("mood") val mood: String?,
    @Column("thumbnail_url") val thumbnailUrl: String?,
    @Column("created_at") val createdAt: LocalDateTime? = null,
) {
    fun toDomain() = Place(
        id = id,
        userId = userId,
        placeName = placeName,
        address = address,
        category = category,
        recommendedMenu = recommendedMenu?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() },
        mood = mood,
        thumbnailUrl = thumbnailUrl,
    )

    companion object {
        fun from(place: Place) = PlaceEntity(
            userId = place.userId,
            placeName = place.placeName,
            address = place.address,
            category = place.category,
            recommendedMenu = place.recommendedMenu?.joinToString(", "),
            mood = place.mood,
            thumbnailUrl = place.thumbnailUrl,
        )
    }
}
