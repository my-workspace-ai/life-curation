package com.lifecuration.application.usecase

import com.lifecuration.application.model.Place

interface AnalyzePlaceUseCase {
    fun analyze(youtubeUrl: String): List<Place>
}
