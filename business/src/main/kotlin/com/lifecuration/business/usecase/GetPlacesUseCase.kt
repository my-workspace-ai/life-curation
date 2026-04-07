package com.lifecuration.business.usecase

import com.lifecuration.business.model.Place

interface GetPlacesUseCase {
    fun getByUserId(userId: Long): List<Place>
}
