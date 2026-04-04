package com.lifecuration.api.config

import com.lifecuration.application.port.YoutubeAnalyzerPort
import com.lifecuration.application.service.PlaceService
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration

@Configuration
class ApplicationConfig {

    @Bean
    fun analyzePlaceUseCase(youtubeAnalyzerPort: YoutubeAnalyzerPort): AnalyzePlaceUseCase =
        PlaceService(youtubeAnalyzerPort)
}
