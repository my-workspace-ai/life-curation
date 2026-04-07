package com.lifecuration.business.usecase

import com.lifecuration.business.model.Place
import java.util.UUID

interface GetPlacesUseCase {
    fun getByUserId(userId: UUID): List<Place>
}
