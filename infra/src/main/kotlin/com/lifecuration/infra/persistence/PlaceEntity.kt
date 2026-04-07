package com.lifecuration.infra.persistence

import com.github.f4b6a3.uuid.UuidCreator
import com.lifecuration.business.model.Place
import org.springframework.data.annotation.Id
import org.springframework.data.relational.core.mapping.Column
import org.springframework.data.relational.core.mapping.Table
import java.time.LocalDateTime
import java.util.UUID

@Table("place")
data class PlaceEntity(
    @Id @Column("id") val id: UUID,
    @Column("user_id") val userId: UUID?,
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
            id = place.id ?: UuidCreator.getTimeOrderedEpochPlus1(),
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
