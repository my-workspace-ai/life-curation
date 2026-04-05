package com.lifecuration.application.usecase

import com.lifecuration.application.model.Place

interface SavePlaceUseCase {
    fun save(places: List<Place>): List<Place>
}
