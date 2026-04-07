package com.lifecuration.business.port

import com.lifecuration.business.model.Place
import java.util.UUID

interface PlaceRepositoryPort {
    fun save(place: Place): Place
    fun countByUserId(userId: UUID): Int
    fun findAllByUserId(userId: UUID): List<Place>
    fun findByIdAndUserId(id: UUID, userId: UUID): Place?
    fun deleteById(id: UUID)
}
