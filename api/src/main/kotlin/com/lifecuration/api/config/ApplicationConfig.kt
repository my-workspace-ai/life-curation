package com.lifecuration.api.config

import com.lifecuration.application.port.PlaceRepositoryPort
import com.lifecuration.application.port.YoutubeAnalyzerPort
import com.lifecuration.application.service.PlaceService
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import com.lifecuration.application.usecase.SavePlaceUseCase
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.web.client.RestTemplate

@Configuration
class ApplicationConfig {

    @Bean
    fun restTemplate(): RestTemplate = RestTemplate()

    @Bean
    fun placeService(
        youtubeAnalyzerPort: YoutubeAnalyzerPort,
        placeRepositoryPort: PlaceRepositoryPort,
    ): PlaceService = PlaceService(youtubeAnalyzerPort, placeRepositoryPort)

    @Bean
    fun analyzePlaceUseCase(placeService: PlaceService): AnalyzePlaceUseCase = placeService

    @Bean
    fun savePlaceUseCase(placeService: PlaceService): SavePlaceUseCase = placeService
}
