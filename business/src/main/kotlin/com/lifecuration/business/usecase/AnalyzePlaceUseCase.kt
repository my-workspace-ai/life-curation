package com.lifecuration.business.usecase

import com.lifecuration.business.model.Place

interface AnalyzePlaceUseCase {
    fun analyze(youtubeUrl: String): List<Place>
}
