package com.lifecuration.business.port

import com.lifecuration.business.model.Place

interface YoutubeAnalyzerPort {
    fun analyze(youtubeUrl: String): List<Place>
}
