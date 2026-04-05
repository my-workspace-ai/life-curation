package com.lifecuration.application.usecase

interface DeletePlaceUseCase {
    fun delete(id: Long, userId: Long)
}
