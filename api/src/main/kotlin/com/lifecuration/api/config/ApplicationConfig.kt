package com.lifecuration.api.config

import com.lifecuration.application.port.PlaceRepositoryPort
import com.lifecuration.application.port.UserPlanRepositoryPort
import com.lifecuration.application.port.YoutubeAnalyzerPort
import com.lifecuration.application.service.PlaceService
import com.lifecuration.application.usecase.AnalyzePlaceUseCase
import com.lifecuration.application.usecase.DeletePlaceUseCase
import com.lifecuration.application.usecase.GetPlacesUseCase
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
        userPlanRepositoryPort: UserPlanRepositoryPort,
    ): PlaceService = PlaceService(youtubeAnalyzerPort, placeRepositoryPort, userPlanRepositoryPort)

    @Bean
    fun analyzePlaceUseCase(placeService: PlaceService): AnalyzePlaceUseCase = placeService

    @Bean
    fun savePlaceUseCase(placeService: PlaceService): SavePlaceUseCase = placeService

    @Bean
    fun getPlacesUseCase(placeService: PlaceService): GetPlacesUseCase = placeService

    @Bean
    fun deletePlaceUseCase(placeService: PlaceService): DeletePlaceUseCase = placeService
}
