package com.lifecuration.application.port

import com.lifecuration.application.model.Place

interface PlaceRepositoryPort {
    fun save(place: Place): Place
    fun findAll(): List<Place>
    fun findById(id: Long): Place?
    fun deleteById(id: Long)
}
