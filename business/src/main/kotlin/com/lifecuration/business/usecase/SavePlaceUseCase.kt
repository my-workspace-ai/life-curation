package com.lifecuration.business.usecase

import com.lifecuration.business.model.Place
import java.util.UUID

interface SavePlaceUseCase {
    fun save(userId: UUID, places: List<Place>): List<Place>
}
