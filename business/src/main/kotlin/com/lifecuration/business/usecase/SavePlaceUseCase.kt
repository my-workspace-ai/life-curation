package com.lifecuration.business.usecase

import com.lifecuration.business.model.Place

interface SavePlaceUseCase {
    fun save(userId: Long, places: List<Place>): List<Place>
}
