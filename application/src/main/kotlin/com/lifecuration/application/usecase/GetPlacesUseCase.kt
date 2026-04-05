package com.lifecuration.application.usecase

import com.lifecuration.application.model.Place

interface GetPlacesUseCase {
    fun getByUserId(userId: Long): List<Place>
}
