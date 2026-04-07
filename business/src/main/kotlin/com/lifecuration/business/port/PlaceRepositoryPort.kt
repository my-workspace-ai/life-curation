package com.lifecuration.business.port

import com.lifecuration.business.model.Place

interface PlaceRepositoryPort {
    fun save(place: Place): Place
    fun countByUserId(userId: Long): Int
    fun findAllByUserId(userId: Long): List<Place>
    fun findByIdAndUserId(id: Long, userId: Long): Place?
    fun deleteById(id: Long)
}
