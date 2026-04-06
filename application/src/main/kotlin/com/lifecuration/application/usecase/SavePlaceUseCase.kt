package com.lifecuration.application.usecase

import com.lifecuration.application.model.Place

interface SavePlaceUseCase {
    fun save(userId: Long, places: List<Place>): List<Place>
}
