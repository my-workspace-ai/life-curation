package com.lifecuration.application.port

import com.lifecuration.application.model.Place

interface YoutubeAnalyzerPort {
    fun analyze(youtubeUrl: String): List<Place>
}
